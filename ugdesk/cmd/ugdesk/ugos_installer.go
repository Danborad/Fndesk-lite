package main

import (
	"bytes"
	"crypto/md5"
	"crypto/rand"
	"crypto/rsa"
	"crypto/x509"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"encoding/pem"
	"errors"
	"fmt"
	"io"
	"log"
	"mime/multipart"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"syscall"
	"time"

	"golang.org/x/crypto/ssh"
)

type ugosConfig struct {
	Username    string `json:"username"`
	Password    string `json:"password"`
	InstallPath string `json:"installPath"`
	BaseURL     string `json:"baseUrl"`
}

type ugosSession struct {
	BaseURL  string
	SecKey   string
	EncToken string
	Client   *http.Client
}

func ugosConfigPath() string {
	return filepath.Join(dataDir, "ugos_auth.json")
}

func loadUgosConfig() ugosConfig {
	cfg := ugosConfig{
		InstallPath: "/volume1",
		BaseURL:     "http://127.0.0.1:9999",
	}
	b, err := os.ReadFile(ugosConfigPath())
	if err != nil {
		return cfg
	}
	_ = json.Unmarshal(b, &cfg)
	if strings.TrimSpace(cfg.InstallPath) == "" {
		cfg.InstallPath = "/volume1"
	}
	if strings.TrimSpace(cfg.BaseURL) == "" {
		cfg.BaseURL = "http://127.0.0.1:9999"
	}
	return cfg
}

func saveUgosConfig(cfg ugosConfig) error {
	if strings.TrimSpace(cfg.InstallPath) == "" {
		cfg.InstallPath = "/volume1"
	}
	if strings.TrimSpace(cfg.BaseURL) == "" {
		cfg.BaseURL = "http://127.0.0.1:9999"
	}
	b, _ := json.MarshalIndent(cfg, "", "  ")
	return os.WriteFile(ugosConfigPath(), b, 0600)
}

func parseRSAPublicKey(raw []byte) (*rsa.PublicKey, error) {
	trimmed := bytes.TrimSpace(raw)
	if !bytes.HasPrefix(trimmed, []byte("-----")) {
		if decoded, err := base64.StdEncoding.DecodeString(string(trimmed)); err == nil {
			trimmed = decoded
		}
	}
	block, _ := pem.Decode(trimmed)
	if block == nil {
		return nil, errors.New("无法解析 RSA PEM 公钥")
	}
	if pubAny, err := x509.ParsePKIXPublicKey(block.Bytes); err == nil {
		if pub, ok := pubAny.(*rsa.PublicKey); ok {
			return pub, nil
		}
	}
	if pub, err := x509.ParsePKCS1PublicKey(block.Bytes); err == nil {
		return pub, nil
	}
	return nil, errors.New("不支持的 RSA 公钥格式")
}

func rsaEncryptLong(pub *rsa.PublicKey, plain []byte) (string, error) {
	const chunkSize = 117
	var out bytes.Buffer
	for i := 0; i < len(plain); i += chunkSize {
		end := i + chunkSize
		if end > len(plain) {
			end = len(plain)
		}
		enc, err := rsa.EncryptPKCS1v15(rand.Reader, pub, plain[i:end])
		if err != nil {
			return "", err
		}
		out.Write(enc)
	}
	return base64.StdEncoding.EncodeToString(out.Bytes()), nil
}

func md5Hex(s string) string {
	sum := md5.Sum([]byte(s))
	return hex.EncodeToString(sum[:])
}

func ugosLogin(cfg ugosConfig) (*ugosSession, error) {
	if strings.TrimSpace(cfg.Username) == "" || cfg.Password == "" {
		return nil, errors.New("请先在「设置」中配置绿联管理员账号与密码")
	}
	baseURL := strings.TrimRight(strings.TrimSpace(cfg.BaseURL), "/")
	if baseURL == "" {
		baseURL = "http://127.0.0.1:9999"
	}
	client := &http.Client{Timeout: 20 * time.Second}

	// 1. /ugreen/v1/verify/check 获取 RSA 公钥
	checkBody, _ := json.Marshal(map[string]string{"username": cfg.Username})
	resp, err := client.Post(baseURL+"/ugreen/v1/verify/check", "application/json", bytes.NewReader(checkBody))
	if err != nil {
		return nil, fmt.Errorf("连接绿联系统失败: %v", err)
	}
	_, _ = io.Copy(io.Discard, resp.Body)
	resp.Body.Close()

	rsaHeader := resp.Header.Get("X-Rsa-Token")
	if rsaHeader == "" {
		return nil, errors.New("未获取到绿联登录公钥 (X-Rsa-Token)")
	}
	pubKey, err := parseRSAPublicKey([]byte(rsaHeader))
	if err != nil {
		return nil, err
	}
	encPwd, err := rsaEncryptLong(pubKey, []byte(cfg.Password))
	if err != nil {
		return nil, fmt.Errorf("密码加密失败: %v", err)
	}

	// 2. /ugreen/v1/verify/login 登录
	loginPayload, _ := json.Marshal(map[string]any{
		"username":  cfg.Username,
		"password":  encPwd,
		"keepalive": true,
		"otp":       false,
		"is_simple": true,
	})
	resp2, err := client.Post(baseURL+"/ugreen/v1/verify/login", "application/json", bytes.NewReader(loginPayload))
	if err != nil {
		return nil, fmt.Errorf("登录绿联系统失败: %v", err)
	}
	defer resp2.Body.Close()
	body2, _ := io.ReadAll(io.LimitReader(resp2.Body, 1024*1024))

	var loginResp struct {
		Code int    `json:"code"`
		Msg  string `json:"msg"`
		Data struct {
			Token     string `json:"token"`
			PublicKey string `json:"public_key"`
			Role      string `json:"role"`
		} `json:"data"`
	}
	if err := json.Unmarshal(body2, &loginResp); err != nil {
		return nil, fmt.Errorf("解析绿联登录响应失败: %v", err)
	}
	if loginResp.Code != 200 || loginResp.Data.Token == "" {
		msg := loginResp.Msg
		if msg == "" {
			msg = fmt.Sprintf("错误码 %d", loginResp.Code)
		}
		return nil, errors.New("绿联登录失败: " + msg)
	}
	if loginResp.Data.Role != "" && !strings.EqualFold(loginResp.Data.Role, "admin") {
		return nil, errors.New("该账号不是管理员，无法安装/卸载系统应用")
	}
	srvPub, err := parseRSAPublicKey([]byte(loginResp.Data.PublicKey))
	if err != nil {
		return nil, fmt.Errorf("解析会话公钥失败: %v", err)
	}
	encTok, err := rsaEncryptLong(srvPub, []byte(loginResp.Data.Token))
	if err != nil {
		return nil, fmt.Errorf("Token 加密失败: %v", err)
	}

	return &ugosSession{
		BaseURL:  baseURL,
		SecKey:   md5Hex(loginResp.Data.Token),
		EncToken: encTok,
		Client:   client,
	}, nil
}

func ugosDoJSON(sess *ugosSession, method, path string, bodyObj any) (int, map[string]any, error) {
	var bodyReader io.Reader
	if bodyObj != nil {
		b, err := json.Marshal(bodyObj)
		if err != nil {
			return 0, nil, err
		}
		bodyReader = bytes.NewReader(b)
	}
	req, err := http.NewRequest(method, sess.BaseURL+path, bodyReader)
	if err != nil {
		return 0, nil, err
	}
	req.Header.Set("X-Ugreen-Security-Key", sess.SecKey)
	req.Header.Set("X-Ugreen-Token", sess.EncToken)
	if bodyObj != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	resp, err := sess.Client.Do(req)
	if err != nil {
		return 0, nil, err
	}
	defer resp.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(resp.Body, 4*1024*1024))
	if err != nil {
		return resp.StatusCode, nil, err
	}
	var out map[string]any
	if err := json.Unmarshal(raw, &out); err != nil {
		return resp.StatusCode, nil, fmt.Errorf("非 JSON 响应 (%d): %s", resp.StatusCode, string(raw))
	}
	return resp.StatusCode, out, nil
}

func ugosUploadUpk(sess *ugosSession, filename string, upkBytes []byte) error {
	var buf bytes.Buffer
	mw := multipart.NewWriter(&buf)
	fw, err := mw.CreateFormFile("file", filename)
	if err != nil {
		return err
	}
	if _, err := fw.Write(upkBytes); err != nil {
		return err
	}
	_ = mw.WriteField("chunks", "1")
	_ = mw.WriteField("chunk", "0")
	_ = mw.Close()

	req, err := http.NewRequest(http.MethodPost, sess.BaseURL+"/ugreen/v1/app/info/upload", &buf)
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", mw.FormDataContentType())
	req.Header.Set("X-Ugreen-Security-Key", sess.SecKey)
	req.Header.Set("X-Ugreen-Token", sess.EncToken)

	resp, err := sess.Client.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	raw, _ := io.ReadAll(io.LimitReader(resp.Body, 1024*1024))
	var res map[string]any
	if err := json.Unmarshal(raw, &res); err != nil {
		return fmt.Errorf("上传 .upk 响应异常 (%d): %s", resp.StatusCode, string(raw))
	}
	if intVal(res, "code", 0) != 200 {
		return fmt.Errorf("上传 .upk 失败: %s (code=%d)", strVal(res, "msg"), intVal(res, "code", 0))
	}
	return nil
}

func ugosIsAppInstalled(sess *ugosSession, appID string) bool {
	_, res, err := ugosDoJSON(sess, http.MethodGet, "/ugreen/v1/app/info?id="+url.QueryEscape(appID)+"&attachStatus=true", nil)
	if err != nil || intVal(res, "code", 0) != 200 {
		return false
	}
	data, _ := res["data"].(map[string]any)
	if data == nil {
		return false
	}
	// attach_status / install_status 为 1 或 is_installed 为 true
	if b, ok := data["is_installed"].(bool); ok && b {
		return true
	}
	if intVal(data, "install_status", 0) == 1 || intVal(data, "attach_status", 0) == 1 {
		return true
	}
	if statusObj, ok := data["status"].(map[string]any); ok {
		if b, ok := statusObj["is_installed"].(bool); ok && b {
			return true
		}
	}
	return false
}

func ugosUninstallWithSession(sess *ugosSession, appID string) error {
	_, res, err := ugosDoJSON(sess, http.MethodPost, "/ugreen/v1/app/uninstall", map[string]any{
		"ids":            []string{appID},
		"clean":          true,
		"user_data_keys": []any{},
	})
	if err != nil {
		return err
	}
	if intVal(res, "code", 0) != 200 {
		return fmt.Errorf("卸载失败: %s", strVal(res, "msg"))
	}
	return nil
}

func ugosInstallUpk(cfg ugosConfig, appID, filename string, upkBytes []byte) error {
	sess, err := ugosLogin(cfg)
	if err != nil {
		return err
	}
	alreadyInstalled := ugosIsAppInstalled(sess, appID)
	// 直接上传并覆盖安装/升级，不再先卸载（保留原有分配端口与浏览器 Origin 登录态）
	if err := ugosUploadUpk(sess, filename, upkBytes); err != nil {
		return err
	}
	installPath := strings.TrimSpace(cfg.InstallPath)
	if installPath == "" {
		installPath = "/volume1"
	}
	_, res, err := ugosDoJSON(sess, http.MethodPost, "/ugreen/v1/app/inst/manual", map[string]any{
		"installPath": installPath,
		"id":          appID,
		"as_default":  false,
		"parameters":  []any{},
		"version":     1,
	})
	if err != nil {
		return fmt.Errorf("触发安装请求失败: %v", err)
	}
	if intVal(res, "code", 0) != 200 {
		return fmt.Errorf("应用中心安装失败: %s (code=%d)", strVal(res, "msg"), intVal(res, "code", 0))
	}

	if alreadyInstalled {
		// 覆盖安装时 app_serv 异步解压并重写 Nginx 配置，避免旧的已安装状态导致 800ms 即误判完成
		time.Sleep(2500 * time.Millisecond)
	}

	// 轮询安装结果（最多 45 秒）
	deadline := time.Now().Add(45 * time.Second)
	for time.Now().Before(deadline) {
		time.Sleep(800 * time.Millisecond)
		if ugosIsAppInstalled(sess, appID) {
			return nil
		}
		_, stRes, stErr := ugosDoJSON(sess, http.MethodGet, "/ugreen/v1/app/states", nil)
		if stErr == nil && intVal(stRes, "code", 0) == 200 {
			if stData, ok := stRes["data"].(map[string]any); ok {
				if appSt, ok := stData[appID].(map[string]any); ok {
					errCode := intVal(appSt, "error_code", 0)
					if errCode != 0 {
						return fmt.Errorf("安装过程出错 (code=%d): %s", errCode, strVal(appSt, "msg"))
					}
					if b, ok := appSt["is_installed"].(bool); ok && b {
						return nil
					}
				}
			}
		}
	}
	return errors.New("安装超时，请稍后在绿联应用中心查看状态")
}

func ugosUninstallApp(cfg ugosConfig, appID string) error {
	sess, err := ugosLogin(cfg)
	if err != nil {
		return err
	}
	return ugosUninstallWithSession(sess, appID)
}

func handleUgosConfigGet(w http.ResponseWriter, r *http.Request) {
	cfg := loadUgosConfig()
	sendJSON(w, 200, map[string]any{
		"success":     true,
		"configured":  cfg.Username != "" && cfg.Password != "",
		"username":    cfg.Username,
		"installPath": cfg.InstallPath,
	})
}

func handleUgosConfigPost(w http.ResponseWriter, r *http.Request) {
	body, err := parseJSONBody(r)
	if err != nil {
		sendJSON(w, 400, map[string]any{"success": false, "message": err.Error()})
		return
	}
	old := loadUgosConfig()
	username := strVal(body, "username")
	password := strVal(body, "password")
	installPath := strVal(body, "installPath")
	if username == "" {
		sendJSON(w, 400, map[string]any{"success": false, "message": "绿联管理员账号不能为空"})
		return
	}
	if password == "" {
		password = old.Password
	}
	if password == "" {
		sendJSON(w, 400, map[string]any{"success": false, "message": "绿联管理员密码不能为空"})
		return
	}
	if installPath == "" {
		installPath = "/volume1"
	}
	cfg := ugosConfig{
		Username:    username,
		Password:    password,
		InstallPath: installPath,
		BaseURL:     old.BaseURL,
	}
	if _, err := ugosLogin(cfg); err != nil {
		sendJSON(w, 400, map[string]any{"success": false, "message": err.Error()})
		return
	}
	if err := saveUgosConfig(cfg); err != nil {
		sendJSON(w, 500, map[string]any{"success": false, "message": "保存配置失败: " + err.Error()})
		return
	}

	restarting := false
	sshBootstrapped := false
	msg := "绿联应用中心账号验证并保存成功！"
	if !isSandboxPrivileged() {
		if err := bootstrapSandboxViaSSH(cfg.Username, cfg.Password); err != nil {
			log.Printf("[UGDesk Lite] 本机 SSH 自动放行沙盒失败: %v\n", err)
			msg = fmt.Sprintf("应用中心连接成功！但自动开启 Docker 权限失败（%v），请确认已在绿联控制面板开启 SSH 后再点一次保存", err)
		} else {
			restarting = true
			sshBootstrapped = true
			msg = "验证成功！已自动通过本机 SSH 放行 Docker 与原生权限，正在重启生效..."
			log.Printf("[UGDesk Lite] 已通过本机 SSH 自动写入 systemd drop-in，即将重启服务\n")
		}
	}

	sendJSON(w, 200, map[string]any{
		"success":         true,
		"configured":      true,
		"username":        cfg.Username,
		"installPath":     cfg.InstallPath,
		"restarting":      restarting,
		"sshBootstrapped": sshBootstrapped,
		"message":         msg,
	})
}

func handleUgosConfigTest(w http.ResponseWriter, r *http.Request) {
	cfg := loadUgosConfig()
	if _, err := ugosLogin(cfg); err != nil {
		sendJSON(w, 400, map[string]any{"success": false, "message": err.Error()})
		return
	}
	sendJSON(w, 200, map[string]any{"success": true, "message": "绿联应用中心连接正常"})
}

func handleInstallIconUpk(w http.ResponseWriter, r *http.Request) {
	trimmed := strings.TrimPrefix(r.URL.Path, "/api/icons/")
	idStr := strings.TrimSuffix(trimmed, "/install-upk")
	id, err := strconv.Atoi(strings.TrimSpace(idStr))
	if err != nil || id <= 0 {
		sendJSON(w, 400, map[string]any{"success": false, "message": "非法的图标 ID"})
		return
	}

	cfg := loadUgosConfig()
	if cfg.Username == "" || cfg.Password == "" {
		sendJSON(w, 400, map[string]any{"success": false, "needConfig": true, "message": "请先在「设置」中配置绿联管理员账号与密码"})
		return
	}

	icons := readIcons()
	idx := -1
	for i, it := range icons {
		if intVal(it, "id", 0) == id {
			idx = i
			break
		}
	}
	if idx == -1 {
		sendJSON(w, 404, map[string]any{"success": false, "message": "未找到对应的图标配置"})
		return
	}

	appID, slug, arch, upkBytes, err := buildIconUpkBytes(icons[idx], id)
	if err != nil {
		sendJSON(w, 500, map[string]any{"success": false, "message": err.Error()})
		return
	}
	filename := fmt.Sprintf("ugdesk_app_%s_%s.upk", slug, arch)
	if err := ugosInstallUpk(cfg, appID, filename, upkBytes); err != nil {
		sendJSON(w, 500, map[string]any{"success": false, "message": err.Error()})
		return
	}

	icons[idx]["nativeAppId"] = appID
	icons[idx]["nativeInstalled"] = true
	_ = writeIcons(icons)
	_, _ = syncNativeShortcuts()

	patched, asyncPending, patchErr := patchAppNginxProxy(appID)
	msg := "已安装为绿联原生应用，PC 桌面与手机端均已生效"
	if patchErr != nil {
		log.Printf("[UGDesk Lite] 修正应用 %s Nginx 反代配置失败: %v\n", appID, patchErr)
		msg = fmt.Sprintf("原生应用已安装，但自动配置反代失败（%v）", patchErr)
	} else if asyncPending {
		log.Printf("[UGDesk Lite] 应用 %s 的 Nginx 配置尚未落盘，已转入后台自动轮询补修\n", appID)
	} else if patched {
		log.Printf("[UGDesk Lite] 已自动修正应用 %s 的 Nginx 全协议反代规则并热重载\n", appID)
	}

	sendJSON(w, 200, map[string]any{
		"success":      true,
		"nativeAppId":  appID,
		"nginxPatched": patched,
		"nginxPending": asyncPending,
		"message":      msg,
	})
}

func handleUninstallIconUpk(w http.ResponseWriter, r *http.Request) {
	trimmed := strings.TrimPrefix(r.URL.Path, "/api/icons/")
	idStr := strings.TrimSuffix(trimmed, "/uninstall-upk")
	id, err := strconv.Atoi(strings.TrimSpace(idStr))
	if err != nil || id <= 0 {
		sendJSON(w, 400, map[string]any{"success": false, "message": "非法的图标 ID"})
		return
	}

	cfg := loadUgosConfig()
	icons := readIcons()
	idx := -1
	for i, it := range icons {
		if intVal(it, "id", 0) == id {
			idx = i
			break
		}
	}
	if idx == -1 {
		sendJSON(w, 404, map[string]any{"success": false, "message": "未找到对应的图标配置"})
		return
	}
	appID := strVal(icons[idx], "nativeAppId")
	if appID != "" && cfg.Username != "" && cfg.Password != "" {
		if err := ugosUninstallApp(cfg, appID); err != nil {
			sendJSON(w, 500, map[string]any{"success": false, "message": err.Error()})
			return
		}
	}
	delete(icons[idx], "nativeInstalled")
	_ = writeIcons(icons)
	_, _ = syncNativeShortcuts()
	sendJSON(w, 200, map[string]any{"success": true, "message": "已卸载原生应用并恢复为快捷方式"})
}

const (
	managedAppPrefix = "com.ugdesk.app."
	nginxServerDir   = "/etc/nginx/server.d"
)

var (
	reRootRedirectLoc = regexp.MustCompile(`(?s)\n?[ \t]*location\s+\^/\$\s*\{[^{}]*\}[ \t]*\n?`)
	reSecurityInclude = regexp.MustCompile(`(?m)^[ \t]*include[ \t]+/etc/nginx/ugreen_security\.conf;[ \t]*\r?\n?`)
	reDoubleSlashLoc  = regexp.MustCompile(`(?m)^([ \t]*)location\s+~\s+\^//\s*\{`)
	reInterceptOn     = regexp.MustCompile(`(?m)^([ \t]*)proxy_intercept_errors\s+on;`)
)

func patchNginxConfContent(src string) (string, bool) {
	if !strings.Contains(src, "proxy_pass http://unix:///var/ugreen/gateway_app_proxy.sock;") {
		return src, false
	}
	dst := reRootRedirectLoc.ReplaceAllString(src, "\n")
	dst = reSecurityInclude.ReplaceAllString(dst, "")
	dst = reDoubleSlashLoc.ReplaceAllString(dst, "${1}location / {")
	dst = reInterceptOn.ReplaceAllString(dst, "${1}proxy_intercept_errors off;")
	if !strings.Contains(dst, "client_max_body_size 0;") {
		reLocSlash := regexp.MustCompile(`(?m)^([ \t]*)location / \{`)
		dst = reLocSlash.ReplaceAllString(dst, "${1}location / {\n${1}    client_max_body_size 0;")
	}
	openBraces := strings.Count(dst, "{")
	closeBraces := strings.Count(dst, "}")
	if openBraces == 0 || openBraces != closeBraces {
		return src, false
	}
	if dst == src {
		return src, false
	}
	return dst, true
}

func reloadHostNginx() error {
	var lastErr error
	for _, pidFile := range []string{"/run/nginx.pid", "/var/run/nginx.pid"} {
		raw, err := os.ReadFile(pidFile)
		if err != nil {
			lastErr = err
			continue
		}
		pid, err := strconv.Atoi(strings.TrimSpace(string(raw)))
		if err != nil || pid <= 1 {
			lastErr = fmt.Errorf("无效的 nginx PID (%s): %q", pidFile, strings.TrimSpace(string(raw)))
			continue
		}
		if err := syscall.Kill(pid, syscall.SIGHUP); err != nil {
			return fmt.Errorf("向 nginx (pid=%d) 发送 SIGHUP 失败: %v", pid, err)
		}
		return nil
	}
	if lastErr == nil {
		lastErr = errors.New("未找到 nginx.pid")
	}
	return lastErr
}

func writeNginxConfAtomic(confPath string, content []byte) error {
	tmpFile, err := os.CreateTemp(filepath.Dir(confPath), ".ugdesk-nginx-*.tmp")
	if err == nil {
		tmpPath := tmpFile.Name()
		_, wErr := tmpFile.Write(content)
		cErr := tmpFile.Chmod(0644)
		clErr := tmpFile.Close()
		if wErr == nil && cErr == nil && clErr == nil {
			if rErr := os.Rename(tmpPath, confPath); rErr == nil {
				return nil
			}
		}
		_ = os.Remove(tmpPath)
	}
	return os.WriteFile(confPath, content, 0644)
}

func tryPatchAppNginxOnce(confPath string) (bool, error) {
	raw, err := os.ReadFile(confPath)
	if err != nil {
		return false, err
	}
	patched, changed := patchNginxConfContent(string(raw))
	if !changed {
		return false, nil
	}
	if err := writeNginxConfAtomic(confPath, []byte(patched)); err != nil {
		return false, fmt.Errorf("写入 %s 失败: %v", confPath, err)
	}
	if err := reloadHostNginx(); err != nil {
		return true, err
	}
	return true, nil
}

func watchAppNginxOverwrite(id, path string) {
	go func() {
		for _, sec := range []int{2, 3, 4, 5, 6, 8, 10} {
			time.Sleep(time.Duration(sec) * time.Second)
			patched, err := tryPatchAppNginxOnce(path)
			if err != nil {
				if !os.IsNotExist(err) {
					log.Printf("[UGDesk Lite] 后台守卫复检应用 %s Nginx 反代失败: %v\n", id, err)
				}
				continue
			}
			if patched {
				log.Printf("[UGDesk Lite] 后台守卫检测到应用 %s 的 Nginx 配置被覆盖还原，已自动重新补修并热重载\n", id)
			}
		}
	}()
}

func patchAppNginxProxy(appID string) (bool, bool, error) {
	if !strings.HasPrefix(appID, managedAppPrefix) || strings.Contains(appID, "/") || strings.Contains(appID, "..") {
		return false, false, fmt.Errorf("非法的托管应用 ID: %s", appID)
	}
	if _, err := os.Stat(nginxServerDir); err != nil {
		return false, false, errors.New("未挂载 /etc/nginx/server.d，请先配置宿主机 systemd drop-in")
	}
	confPath := filepath.Join(nginxServerDir, appID+".conf")
	var lastErr error
	for i := 0; i < 8; i++ {
		patched, err := tryPatchAppNginxOnce(confPath)
		if err == nil {
			// 覆盖升级时 app_serv 可能在几秒后延迟重写 conf，始终启动后台守卫兜底复检
			watchAppNginxOverwrite(appID, confPath)
			return patched, false, nil
		}
		lastErr = err
		if !os.IsNotExist(err) {
			return patched, false, err
		}
		time.Sleep(500 * time.Millisecond)
	}
	// 绿联 app_serv 异步生成 Nginx 配置较慢（常见 10~25 秒），转入后台持续轮询补修，避免误报失败
	if os.IsNotExist(lastErr) {
		go func(id, path string) {
			for i := 0; i < 45; i++ {
				time.Sleep(1 * time.Second)
				patched, err := tryPatchAppNginxOnce(path)
				if err == nil {
					if patched {
						log.Printf("[UGDesk Lite] 后台轮询已自动修正应用 %s 的 Nginx 全协议反代规则并热重载\n", id)
					}
					watchAppNginxOverwrite(id, path)
					return
				}
				if !os.IsNotExist(err) {
					log.Printf("[UGDesk Lite] 后台轮询修正应用 %s Nginx 反代失败: %v\n", id, err)
					return
				}
			}
			log.Printf("[UGDesk Lite] 后台等待应用 %s 的 Nginx 配置超时: %s\n", id, path)
		}(appID, confPath)
		return false, true, nil
	}
	return false, false, lastErr
}

func patchAllManagedNginxProxies() {
	entries, err := os.ReadDir(nginxServerDir)
	if err != nil {
		return
	}
	changedCount := 0
	for _, e := range entries {
		name := e.Name()
		if e.IsDir() || !strings.HasPrefix(name, managedAppPrefix) || !strings.HasSuffix(name, ".conf") {
			continue
		}
		confPath := filepath.Join(nginxServerDir, name)
		raw, err := os.ReadFile(confPath)
		if err != nil {
			continue
		}
		patched, changed := patchNginxConfContent(string(raw))
		if !changed {
			continue
		}
		if err := writeNginxConfAtomic(confPath, []byte(patched)); err != nil {
			log.Printf("[UGDesk Lite] 自愈更新 %s 失败: %v\n", confPath, err)
			continue
		}
		changedCount++
	}
	if changedCount > 0 {
		if err := reloadHostNginx(); err != nil {
			log.Printf("[UGDesk Lite] 自愈重载 nginx 失败: %v\n", err)
		} else {
			log.Printf("[UGDesk Lite] 启动自愈已修正 %d 个原生应用的 Nginx 反代配置并热重载\n", changedCount)
		}
	}
}

func isSandboxPrivileged() bool {
	hasDocker := false
	for _, sock := range []string{"/run/docker.sock", "/var/run/docker.sock"} {
		if _, err := os.Stat(sock); err == nil {
			hasDocker = true
			break
		}
	}
	if !hasDocker {
		return false
	}
	if info, err := os.Stat(nginxServerDir); err != nil || !info.IsDir() {
		return false
	}
	return true
}

func bootstrapSandboxViaSSH(username, password string) error {
	if strings.TrimSpace(username) == "" || password == "" {
		return errors.New("缺少管理员账号或密码")
	}

	candidates := []string{strings.TrimSpace(username)}
	lower := strings.ToLower(candidates[0])
	if lower != candidates[0] {
		candidates = append(candidates, lower)
	}

	var client *ssh.Client
	var dialErr error
	var authedUser string

	for _, user := range candidates {
		cfg := &ssh.ClientConfig{
			User: user,
			Auth: []ssh.AuthMethod{
				ssh.Password(password),
				ssh.KeyboardInteractive(func(_, _ string, questions []string, _ []bool) ([]string, error) {
					ans := make([]string, len(questions))
					for i := range ans {
						ans[i] = password
					}
					return ans, nil
				}),
			},
			HostKeyCallback: ssh.InsecureIgnoreHostKey(),
			Timeout:         5 * time.Second,
		}
		c, err := ssh.Dial("tcp", "127.0.0.1:22", cfg)
		if err == nil {
			client = c
			authedUser = user
			break
		}
		dialErr = err
	}
	if client == nil {
		if dialErr != nil && strings.Contains(dialErr.Error(), "connection refused") {
			return errors.New("本机 SSH 服务未开启（127.0.0.1:22 拒绝连接）")
		}
		return fmt.Errorf("SSH 登录失败: %v", dialErr)
	}
	defer client.Close()

	sess, err := client.NewSession()
	if err != nil {
		return fmt.Errorf("创建 SSH 会话失败: %v", err)
	}
	defer sess.Close()

	dropInScript := `set -e
mkdir -p /etc/systemd/system/com.danborad.ugdesk.service.d
cat > /etc/systemd/system/com.danborad.ugdesk.service.d/docker.conf <<'EOF'
[Service]
User=root
Group=root
SupplementaryGroups=docker
BindPaths=-/run/docker.sock
BindPaths=-/ugreen/.config/.nas
BindPaths=-/ugreen/static/shortcut
BindPaths=-/etc/nginx/server.d
BindPaths=-/run/nginx.pid
EOF
systemctl daemon-reload
nohup bash -c 'sleep 1; systemctl restart com.danborad.ugdesk' >/dev/null 2>&1 </dev/null &
`
	var cmdStr string
	if authedUser == "root" {
		cmdStr = "bash -s"
		sess.Stdin = strings.NewReader(dropInScript)
	} else {
		cmdStr = "sudo -S -p '' bash -s"
		sess.Stdin = strings.NewReader(password + "\n" + dropInScript)
	}
	if out, err := sess.CombinedOutput(cmdStr); err != nil {
		msg := strings.TrimSpace(string(out))
		if msg == "" {
			msg = err.Error()
		}
		return fmt.Errorf("执行放行脚本失败: %s", msg)
	}
	return nil
}
