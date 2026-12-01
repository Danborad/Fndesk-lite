package main

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"crypto/tls"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

var (
	port       = getEnv("PORT", getEnv("UGDESK_PORT", "12010"))
	installDir string
	dataDir    string
	cacheDir   string
	wwwDir     string
	configFile string
	pwFile     string
	imgDir     string
	mu         sync.Mutex
)

const maxHTTPBytes = 10 * 1024 * 1024

func getEnv(k, def string) string {
	if v := strings.TrimSpace(os.Getenv(k)); v != "" {
		return v
	}
	return def
}

func initPaths() {
	exe, _ := os.Executable()
	baseDir := filepath.Dir(filepath.Dir(exe))
	installDir = filepath.Clean(getEnv("UGAPP_INSTALL_DIR", baseDir))
	dataDir = filepath.Clean(getEnv("UGAPP_DATA_DIR", filepath.Join(baseDir, "data")))
	cacheDir = filepath.Clean(getEnv("UGAPP_CACHE_DIR", filepath.Join(baseDir, "cache")))
	wwwDir = filepath.Clean(getEnv("UGAPP_WWW_DIR", filepath.Join(baseDir, "www")))
	configFile = filepath.Join(dataDir, "data.json")
	pwFile = filepath.Join(dataDir, "pw.json")
	imgDir = filepath.Join(dataDir, "img")

	_ = os.MkdirAll(dataDir, 0755)
	_ = os.MkdirAll(cacheDir, 0755)
	_ = os.MkdirAll(imgDir, 0755)
	if _, err := os.Stat(configFile); errors.Is(err, os.ErrNotExist) {
		_ = os.WriteFile(configFile, []byte("[]\n"), 0644)
	}
}

type pwRecord struct {
	Hash      string `json:"hash"`
	UpdatedAt string `json:"updatedAt"`
}

func hasPassword() bool {
	b, err := os.ReadFile(pwFile)
	if err != nil {
		return false
	}
	var r pwRecord
	if err := json.Unmarshal(b, &r); err != nil {
		return false
	}
	return r.Hash != ""
}

func sha256Hex(s string) string {
	h := sha256.Sum256([]byte(s))
	return hex.EncodeToString(h[:])
}

func verifyPassword(pwd string) bool {
	if !hasPassword() {
		return true
	}
	b, err := os.ReadFile(pwFile)
	if err != nil {
		return false
	}
	var r pwRecord
	if err := json.Unmarshal(b, &r); err != nil {
		return false
	}
	return r.Hash == sha256Hex(pwd)
}

func setPassword(pwd string) error {
	r := pwRecord{Hash: sha256Hex(pwd), UpdatedAt: time.Now().UTC().Format(time.RFC3339)}
	b, _ := json.MarshalIndent(r, "", "  ")
	return os.WriteFile(pwFile, b, 0600)
}

func getAuthSecret() string {
	b, err := os.ReadFile(pwFile)
	if err == nil {
		var r pwRecord
		if json.Unmarshal(b, &r) == nil && r.Hash != "" {
			return "ugdesk_secret_" + r.Hash
		}
	}
	return "ugdesk_default_secret"
}

func createAuthToken() string {
	rnd := make([]byte, 12)
	_, _ = rand.Read(rnd)
	payload := fmt.Sprintf("%d.%s", time.Now().UnixMilli(), hex.EncodeToString(rnd))
	mac := hmac.New(sha256.New, []byte(getAuthSecret()))
	mac.Write([]byte(payload))
	return payload + "." + hex.EncodeToString(mac.Sum(nil))
}

func verifyAuthToken(token string) bool {
	if !hasPassword() {
		return true
	}
	parts := strings.Split(token, ".")
	if len(parts) != 3 {
		return false
	}
	payload := parts[0] + "." + parts[1]
	mac := hmac.New(sha256.New, []byte(getAuthSecret()))
	mac.Write([]byte(payload))
	expected := hex.EncodeToString(mac.Sum(nil))
	return hmac.Equal([]byte(parts[2]), []byte(expected))
}

func getRequestToken(r *http.Request) string {
	if t := strings.TrimSpace(r.Header.Get("x-auth-token")); t != "" {
		return t
	}
	auth := r.Header.Get("Authorization")
	if len(auth) > 7 && strings.EqualFold(auth[:7], "Bearer ") {
		return strings.TrimSpace(auth[7:])
	}
	if q := strings.TrimSpace(r.URL.Query().Get("token")); q != "" {
		return q
	}
	return ""
}

func getLanIp() string {
	ifaces, err := net.Interfaces()
	if err != nil {
		return "127.0.0.1"
	}
	for _, iface := range ifaces {
		if iface.Flags&net.FlagUp == 0 || iface.Flags&net.FlagLoopback != 0 {
			continue
		}
		addrs, err := iface.Addrs()
		if err != nil {
			continue
		}
		for _, a := range addrs {
			ipNet, ok := a.(*net.IPNet)
			if !ok {
				continue
			}
			ip4 := ipNet.IP.To4()
			if ip4 == nil {
				continue
			}
			s := ip4.String()
			if strings.HasPrefix(s, "192.168.") || strings.HasPrefix(s, "10.") || strings.HasPrefix(s, "172.") {
				return s
			}
		}
	}
	return "127.0.0.1"
}

func readIcons() []map[string]any {
	mu.Lock()
	defer mu.Unlock()
	b, err := os.ReadFile(configFile)
	if err != nil {
		return []map[string]any{}
	}
	var arr []map[string]any
	if err := json.Unmarshal(b, &arr); err != nil || arr == nil {
		return []map[string]any{}
	}
	return arr
}

func writeIcons(arr []map[string]any) error {
	mu.Lock()
	defer mu.Unlock()
	b, err := json.MarshalIndent(arr, "", "  ")
	if err != nil {
		return err
	}
	return os.WriteFile(configFile, b, 0644)
}

func sendJSON(w http.ResponseWriter, code int, data any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Access-Control-Allow-Origin", "*")
	w.Header().Set("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS")
	w.Header().Set("Access-Control-Allow-Headers", "Content-Type, Authorization, x-auth-token")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(data)
}

func parseJSONBody(r *http.Request) (map[string]any, error) {
	body, err := io.ReadAll(io.LimitReader(r.Body, maxHTTPBytes+1))
	if err != nil {
		return nil, err
	}
	if len(body) > maxHTTPBytes {
		return nil, errors.New("请求体过大")
	}
	if len(bytes.TrimSpace(body)) == 0 {
		return map[string]any{}, nil
	}
	var m map[string]any
	if err := json.Unmarshal(body, &m); err != nil {
		return nil, errors.New("JSON 格式错误")
	}
	return m, nil
}

func isValidImageBuffer(buf []byte, contentType string) string {
	if len(buf) < 10 {
		return ""
	}
	n := len(buf)
	if n > 200 {
		n = 200
	}
	prefix := strings.ToLower(strings.TrimSpace(string(buf[:n])))
	if strings.HasPrefix(prefix, "<!doctype") || strings.HasPrefix(prefix, "<html") ||
		strings.Contains(prefix, "<head") || strings.Contains(prefix, "<body") || strings.Contains(prefix, "<script") {
		return ""
	}
	if buf[0] == 0x89 && buf[1] == 0x50 && buf[2] == 0x4e && buf[3] == 0x47 {
		return "image/png"
	}
	if buf[0] == 0xff && buf[1] == 0xd8 && buf[2] == 0xff {
		return "image/jpeg"
	}
	if string(buf[:3]) == "GIF" {
		return "image/gif"
	}
	if buf[0] == 0x00 && buf[1] == 0x00 && (buf[2] == 0x01 || buf[2] == 0x02) && buf[3] == 0x00 {
		return "image/x-icon"
	}
	if len(buf) >= 12 && string(buf[:4]) == "RIFF" && string(buf[8:12]) == "WEBP" {
		return "image/webp"
	}
	if strings.HasPrefix(prefix, "<svg") || (strings.HasPrefix(prefix, "<?xml") && strings.Contains(prefix, "<svg")) || strings.Contains(prefix, "<svg xmlns=") {
		return "image/svg+xml"
	}
	if strings.HasPrefix(contentType, "image/") && !strings.Contains(prefix, "<") {
		return strings.TrimSpace(strings.Split(contentType, ";")[0])
	}
	return ""
}

func httpGetBytes(rawURL string) (string, []byte, error) {
	u, err := url.Parse(rawURL)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") {
		return "", nil, errors.New("仅支持 http/https 协议")
	}
	client := &http.Client{
		Timeout: 4 * time.Second,
		Transport: &http.Transport{
			TLSClientConfig: &tls.Config{InsecureSkipVerify: true},
		},
	}
	req, err := http.NewRequest("GET", rawURL, nil)
	if err != nil {
		return "", nil, err
	}
	req.Header.Set("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36")
	resp, err := client.Do(req)
	if err != nil {
		return "", nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		return "", nil, fmt.Errorf("HTTP %d", resp.StatusCode)
	}
	data, err := io.ReadAll(io.LimitReader(resp.Body, maxHTTPBytes+1))
	if err != nil {
		return "", nil, err
	}
	if len(data) > maxHTTPBytes {
		return "", nil, errors.New("响应体过大")
	}
	return resp.Header.Get("Content-Type"), data, nil
}

func boolVal(m map[string]any, key string) bool {
	if v, ok := m[key]; ok && v != nil {
		switch x := v.(type) {
		case bool:
			return x
		case string:
			return strings.EqualFold(strings.TrimSpace(x), "true") || strings.TrimSpace(x) == "1"
		case float64:
			return x != 0
		case int:
			return x != 0
		}
	}
	return false
}

func strVal(m map[string]any, key string) string {
	if v, ok := m[key]; ok && v != nil {
		return strings.TrimSpace(fmt.Sprintf("%v", v))
	}
	return ""
}

func intVal(m map[string]any, key string, def int) int {
	if v, ok := m[key]; ok && v != nil {
		switch x := v.(type) {
		case float64:
			return int(x)
		case int:
			return x
		case string:
			if n, err := strconv.Atoi(strings.TrimSpace(x)); err == nil {
				return n
			}
		}
	}
	return def
}

func decodeDataURL(dataURL string) ([]byte, string) {
	idx := strings.Index(dataURL, ",")
	if idx < 0 {
		return nil, ""
	}
	header := dataURL[:idx]
	b64 := dataURL[idx+1:]
	raw, err := base64.StdEncoding.DecodeString(b64)
	if err != nil {
		return nil, ""
	}
	return raw, header
}

func handleIconsGet(w http.ResponseWriter, r *http.Request) {
	icons := readIcons()
	now := time.Now().UnixMilli()
	for _, it := range icons {
		if _, ok := it["updatedAt"]; !ok {
			it["updatedAt"] = now
		}
	}
	sendJSON(w, 200, map[string]any{"success": true, "icons": icons})
}

func handleIconsPost(w http.ResponseWriter, r *http.Request) {
	body, err := parseJSONBody(r)
	if err != nil {
		sendJSON(w, 400, map[string]any{"success": false, "message": err.Error()})
		return
	}
	title := strVal(body, "fndata_Title")
	if title == "" {
		sendJSON(w, 400, map[string]any{"success": false, "message": "缺少应用标题"})
		return
	}

	icons := readIcons()
	targetID := intVal(body, "id", 0)
	if targetID <= 0 {
		maxID := 0
		for _, it := range icons {
			if id := intVal(it, "id", 0); id > maxID {
				maxID = id
			}
		}
		targetID = maxID + 1
	}

	existingIdx := -1
	for i, it := range icons {
		if intVal(it, "id", 0) == targetID {
			existingIdx = i
			break
		}
	}

	lanPic := strVal(body, "fndata_LanPic")
	rawPic := strVal(body, "fndata_RawPic")

	if rawDataURL := strVal(body, "rawIconDataUrl"); strings.HasPrefix(rawDataURL, "data:") {
		if rawBytes, hdr := decodeDataURL(rawDataURL); len(rawBytes) > 0 {
			ext := "png"
			switch {
			case strings.Contains(hdr, "image/svg+xml"):
				ext = "svg"
			case strings.Contains(hdr, "image/jpeg"):
				ext = "jpg"
			case strings.Contains(hdr, "image/webp"):
				ext = "webp"
			case strings.Contains(hdr, "image/x-icon"):
				ext = "ico"
			}
			fname := fmt.Sprintf("raw_%d.%s", targetID, ext)
			_ = os.WriteFile(filepath.Join(imgDir, fname), rawBytes, 0644)
			rawPic = "/api/img/" + fname
		}
	}

	if iconDataURL := strVal(body, "iconDataUrl"); strings.HasPrefix(iconDataURL, "data:image") {
		if imgBytes, hdr := decodeDataURL(iconDataURL); len(imgBytes) > 0 {
			ext := "png"
			if strings.Contains(hdr, "image/svg") {
				ext = "svg"
			}
			fname := fmt.Sprintf("%d.%s", targetID, ext)
			_ = os.WriteFile(filepath.Join(imgDir, fname), imgBytes, 0644)
			lanPic = "/api/img/" + fname
		}
	}

	if existingIdx != -1 {
		if lanPic == "" {
			lanPic = strVal(icons[existingIdx], "fndata_LanPic")
		}
		if rawPic == "" {
			rawPic = strVal(icons[existingIdx], "fndata_RawPic")
		}
	}

	item := map[string]any{
		"id":              targetID,
		"fndata_Title":    title,
		"fndata_Lan":      strVal(body, "fndata_Lan"),
		"fndata_Wan":      strVal(body, "fndata_Wan"),
		"fndata_LanPic":   lanPic,
		"fndata_RawPic":   rawPic,
		"fndata_Protocol": intVal(body, "fndata_Protocol", 0),
		"fndata_Sort":     intVal(body, "fndata_Sort", targetID*10),
		"OpenInPage":      intVal(body, "OpenInPage", 0),
		"enable":          intVal(body, "enable", 1),
		"updatedAt":       time.Now().UnixMilli(),
	}
	if cs, ok := body["cropSettings"]; ok && cs != nil {
		item["cropSettings"] = cs
	} else if existingIdx != -1 {
		if oldCS, ok := icons[existingIdx]["cropSettings"]; ok {
			item["cropSettings"] = oldCS
		}
	}
	if existingIdx != -1 {
		if appID := strVal(icons[existingIdx], "nativeAppId"); appID != "" {
			item["nativeAppId"] = appID
		}
		if boolVal(icons[existingIdx], "nativeInstalled") {
			item["nativeInstalled"] = true
		}
	}

	if existingIdx != -1 {
		icons[existingIdx] = item
	} else {
		icons = append(icons, item)
	}
	if err := writeIcons(icons); err != nil {
		sendJSON(w, 500, map[string]any{"success": false, "message": err.Error()})
		return
	}
	_, _ = syncNativeShortcuts()
	sendJSON(w, 200, map[string]any{"success": true, "message": "图标保存成功", "item": item})
}

func handleIconsDelete(w http.ResponseWriter, r *http.Request) {
	idStr := strings.TrimPrefix(r.URL.Path, "/api/icons/")
	id, err := strconv.Atoi(idStr)
	if err != nil || id <= 0 {
		sendJSON(w, 400, map[string]any{"success": false, "message": "非法的图标 ID"})
		return
	}
	icons := readIcons()
	filtered := make([]map[string]any, 0, len(icons))
	var deletedItem map[string]any
	for _, it := range icons {
		if intVal(it, "id", 0) != id {
			filtered = append(filtered, it)
		} else {
			deletedItem = it
		}
	}
	_ = writeIcons(filtered)
	if deletedItem != nil && boolVal(deletedItem, "nativeInstalled") {
		if appID := strVal(deletedItem, "nativeAppId"); appID != "" {
			cfg := loadUgosConfig()
			if cfg.Username != "" && cfg.Password != "" {
				_ = ugosUninstallApp(cfg, appID)
			}
		}
	}
	if entries, err := os.ReadDir(imgDir); err == nil {
		p1 := fmt.Sprintf("%d.", id)
		p2 := fmt.Sprintf("raw_%d.", id)
		for _, e := range entries {
			if strings.HasPrefix(e.Name(), p1) || strings.HasPrefix(e.Name(), p2) {
				_ = os.Remove(filepath.Join(imgDir, e.Name()))
			}
		}
	}
	_, _ = syncNativeShortcuts()
	sendJSON(w, 200, map[string]any{"success": true, "message": "图标已删除"})
}

type dockerPort struct {
	IP          string `json:"IP"`
	PrivatePort int    `json:"PrivatePort"`
	PublicPort  int    `json:"PublicPort"`
	Type        string `json:"Type"`
}

type dockerContainerJSON struct {
	Id         string            `json:"Id"`
	Names      []string          `json:"Names"`
	Image      string            `json:"Image"`
	Status     string            `json:"Status"`
	Ports      []dockerPort      `json:"Ports"`
	Labels     map[string]string `json:"Labels"`
	HostConfig struct {
		NetworkMode string `json:"NetworkMode"`
	} `json:"HostConfig"`
}

type dockerInspectJSON struct {
	Config struct {
		ExposedPorts map[string]any `json:"ExposedPorts"`
		Env          []string       `json:"Env"`
	} `json:"Config"`
	HostConfig struct {
		NetworkMode string `json:"NetworkMode"`
	} `json:"HostConfig"`
}

func isValidPortNum(n int) bool {
	return n >= 1 && n <= 65535
}

func addUniquePort(dst *[]string, seen map[string]bool, pStr string) {
	pStr = strings.TrimSpace(pStr)
	if pStr == "" || seen[pStr] {
		return
	}
	if n, err := strconv.Atoi(pStr); err != nil || !isValidPortNum(n) {
		return
	}
	seen[pStr] = true
	*dst = append(*dst, pStr)
}

func isNonWebEnvKey(k string) bool {
	uk := strings.ToUpper(k)
	for _, bad := range []string{"PEER", "TORRENT", "DHT", "BT_", "UDP", "DB_", "MYSQL", "POSTGRES", "REDIS", "MONGO", "GRPC", "METRICS", "PROMETHEUS", "SSH", "FTP", "SMB", "RPC", "STUN", "TURN"} {
		if strings.Contains(uk, bad) {
			return true
		}
	}
	return false
}

func isPreferredWebEnvKey(k string) int {
	uk := strings.ToUpper(k)
	for i, good := range []string{"WEBUI_PORT", "WEB_PORT", "NGINX_PORT", "UI_PORT", "HTTP_PORT", "DASHBOARD_PORT", "PANEL_PORT", "FRONTEND_PORT"} {
		if uk == good || strings.HasSuffix(uk, "_"+good) {
			return 100 - i
		}
	}
	if uk == "PORT" || uk == "LISTEN_PORT" || uk == "APP_PORT" || uk == "SERVER_PORT" || uk == "API_PORT" {
		return 50
	}
	if strings.HasSuffix(uk, "_PORT") && !isNonWebEnvKey(uk) {
		return 30
	}
	return 0
}

func scorePortValue(pStr string) int {
	n, err := strconv.Atoi(pStr)
	if err != nil {
		return 0
	}
	// 常见非 Web P2P/控制端口降权
	switch n {
	case 51413, 6881, 6882, 52841, 1900, 7359, 5353, 22, 53:
		return -100
	case 80, 443, 3000, 3001, 5000, 5244, 5700, 5777, 7070, 8000, 8080, 8081, 8088, 8096, 8097, 8123, 8200, 8210, 8888, 8989, 9000, 9091, 9321, 16601, 18088, 19798, 23079, 38457:
		return 40
	}
	if (n >= 8000 && n <= 9999) || (n >= 3000 && n <= 3999) || (n >= 5000 && n <= 5999) || (n >= 10000 && n <= 40000) {
		return 15
	}
	return 5
}

func inspectDockerContainer(client *http.Client, cid string) (*dockerInspectJSON, error) {
	resp, err := client.Get("http://docker/containers/" + cid + "/json")
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("inspect HTTP %d", resp.StatusCode)
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, 2*1024*1024))
	if err != nil {
		return nil, err
	}
	var ins dockerInspectJSON
	if err := json.Unmarshal(body, &ins); err != nil {
		return nil, err
	}
	return &ins, nil
}

func queryDockerViaSocket(lanIP string) ([]map[string]any, error) {
	sockPaths := []string{"/run/docker.sock", "/var/run/docker.sock"}
	var lastErr error
	for _, sock := range sockPaths {
		if _, err := os.Stat(sock); err != nil {
			lastErr = err
			continue
		}
		client := &http.Client{
			Timeout: 4 * time.Second,
			Transport: &http.Transport{
				DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
					return (&net.Dialer{Timeout: 2 * time.Second}).DialContext(ctx, "unix", sock)
				},
			},
		}
		resp, err := client.Get("http://docker/containers/json")
		if err != nil {
			lastErr = err
			continue
		}
		body, readErr := io.ReadAll(io.LimitReader(resp.Body, maxHTTPBytes))
		resp.Body.Close()
		if readErr != nil {
			lastErr = readErr
			continue
		}
		if resp.StatusCode != http.StatusOK {
			lastErr = fmt.Errorf("docker socket HTTP %d", resp.StatusCode)
			continue
		}
		var rawList []dockerContainerJSON
		if err := json.Unmarshal(body, &rawList); err != nil {
			lastErr = err
			continue
		}

		// 建立容器名称/ID 到其公开 TCP 端口的映射，便于处理 container:<name> 网络模式
		publicPortsByContainer := make(map[string][]string, len(rawList))
		for _, c := range rawList {
			var pubs []string
			seen := make(map[string]bool)
			for _, p := range c.Ports {
				if (p.Type == "" || p.Type == "tcp") && p.PublicPort > 0 {
					addUniquePort(&pubs, seen, strconv.Itoa(p.PublicPort))
				}
			}
			if len(pubs) > 0 {
				publicPortsByContainer[c.Id] = pubs
				for _, n := range c.Names {
					publicPortsByContainer[strings.TrimPrefix(n, "/")] = pubs
				}
			}
		}

		// 并发 inspect 无 PublicPort 的容器（host / container: 等）
		inspectMap := make(map[string]*dockerInspectJSON)
		var inspectMu sync.Mutex
		var wg sync.WaitGroup
		sem := make(chan struct{}, 8)
		for _, c := range rawList {
			hasPub := false
			for _, p := range c.Ports {
				if p.PublicPort > 0 {
					hasPub = true
					break
				}
			}
			if hasPub {
				continue
			}
			wg.Add(1)
			go func(cid string) {
				defer wg.Done()
				sem <- struct{}{}
				defer func() { <-sem }()
				if ins, err := inspectDockerContainer(client, cid); err == nil && ins != nil {
					inspectMu.Lock()
					inspectMap[cid] = ins
					inspectMu.Unlock()
				}
			}(c.Id)
		}
		wg.Wait()

		list := make([]map[string]any, 0, len(rawList))
		for _, c := range rawList {
			name := ""
			if len(c.Names) > 0 {
				name = strings.TrimPrefix(strings.TrimSpace(c.Names[0]), "/")
			}
			if name == "" && len(c.Id) >= 12 {
				name = c.Id[:12]
			}
			netMode := strings.TrimSpace(c.HostConfig.NetworkMode)
			composeProj := strings.TrimSpace(c.Labels["com.docker.compose.project"])

			var candidates []string
			seenCand := make(map[string]bool)

			// 1) 桥接公开 TCP 端口（过滤纯 UDP 如 1900/udp、7359/udp）
			var tcpPubs []string
			var otherPubs []string
			for _, p := range c.Ports {
				if p.PublicPort > 0 {
					ps := strconv.Itoa(p.PublicPort)
					if p.Type == "" || p.Type == "tcp" {
						tcpPubs = append(tcpPubs, ps)
					} else {
						otherPubs = append(otherPubs, ps)
					}
				}
			}
			// 按 Web 友好度排序 TCP 公开端口（如 Emby: 8097 排在 8921 前，Jellyfin: 8096 排在 8920 前）
			sort.SliceStable(tcpPubs, func(i, j int) bool {
				si, sj := scorePortValue(tcpPubs[i]), scorePortValue(tcpPubs[j])
				if si != sj {
					return si > sj
				}
				ni, _ := strconv.Atoi(tcpPubs[i])
				nj, _ := strconv.Atoi(tcpPubs[j])
				return ni < nj
			})
			for _, ps := range tcpPubs {
				addUniquePort(&candidates, seenCand, ps)
			}

			// 2) 若无公开 TCP 端口（host 模式或 container: 共享模式），通过 inspect 深度识别
			if len(candidates) == 0 {
				if strings.HasPrefix(netMode, "container:") {
					target := strings.TrimPrefix(netMode, "container:")
					for _, ps := range publicPortsByContainer[target] {
						addUniquePort(&candidates, seenCand, ps)
					}
				}
				if ins := inspectMap[c.Id]; ins != nil {
					type scoredPort struct {
						port  string
						score int
					}
					var envPorts []scoredPort
					for _, kv := range ins.Config.Env {
						idx := strings.IndexByte(kv, '=')
						if idx <= 0 {
							continue
						}
						k, v := strings.TrimSpace(kv[:idx]), strings.TrimSpace(kv[idx+1:])
						sc := isPreferredWebEnvKey(k)
						if sc > 0 {
							if n, err := strconv.Atoi(v); err == nil && isValidPortNum(n) {
								envPorts = append(envPorts, scoredPort{port: strconv.Itoa(n), score: sc + scorePortValue(strconv.Itoa(n))})
							}
						}
					}
					sort.SliceStable(envPorts, func(i, j int) bool {
						return envPorts[i].score > envPorts[j].score
					})
					for _, ep := range envPorts {
						addUniquePort(&candidates, seenCand, ep.port)
					}

					// 解析 ExposedPorts（优先仅 TCP、未同时声明 UDP 的端口，排除 BT/P2P 端口）
					hasUDP := make(map[string]bool)
					var tcpExposed []string
					for epKey := range ins.Config.ExposedPorts {
						parts := strings.SplitN(epKey, "/", 2)
						pNum := strings.TrimSpace(parts[0])
						proto := "tcp"
						if len(parts) > 1 {
							proto = strings.ToLower(strings.TrimSpace(parts[1]))
						}
						if proto == "udp" {
							hasUDP[pNum] = true
						} else if proto == "tcp" {
							tcpExposed = append(tcpExposed, pNum)
						}
					}
					sort.SliceStable(tcpExposed, func(i, j int) bool {
						pi, pj := tcpExposed[i], tcpExposed[j]
						ui, uj := hasUDP[pi], hasUDP[pj]
						if ui != uj {
							return !ui
						}
						si, sj := scorePortValue(pi), scorePortValue(pj)
						if si != sj {
							return si > sj
						}
						ni, _ := strconv.Atoi(pi)
						nj, _ := strconv.Atoi(pj)
						return ni < nj
					})
					for _, tp := range tcpExposed {
						if hasUDP[tp] && scorePortValue(tp) < 0 {
							continue
						}
						addUniquePort(&candidates, seenCand, tp)
					}
				}
				// 兜底检查 Traefik / 反向代理 Labels 里的端口
				for k, v := range c.Labels {
					if strings.Contains(strings.ToLower(k), ".server.port") {
						addUniquePort(&candidates, seenCand, v)
					}
				}
				// 最后兜底 PrivatePort
				for _, p := range c.Ports {
					if (p.Type == "" || p.Type == "tcp") && p.PrivatePort > 0 {
						addUniquePort(&candidates, seenCand, strconv.Itoa(p.PrivatePort))
					}
				}
				for _, ps := range otherPubs {
					addUniquePort(&candidates, seenCand, ps)
				}
			}

			hostPort := ""
			if len(candidates) > 0 {
				hostPort = candidates[0]
			}
			if candidates == nil {
				candidates = []string{}
			}

			seenPorts := make(map[string]bool)
			var portParts []string
			for _, p := range c.Ports {
				typ := p.Type
				if typ == "" {
					typ = "tcp"
				}
				var text string
				if p.PublicPort > 0 {
					text = fmt.Sprintf("%d->%d/%s", p.PublicPort, p.PrivatePort, typ)
				} else if p.PrivatePort > 0 {
					text = fmt.Sprintf("%d/%s", p.PrivatePort, typ)
				}
				if text != "" && !seenPorts[text] {
					seenPorts[text] = true
					portParts = append(portParts, text)
				}
			}
			lanURL := ""
			if hostPort != "" {
				lanURL = fmt.Sprintf("http://%s:%s", lanIP, hostPort)
			}
			list = append(list, map[string]any{
				"name":           name,
				"image":          c.Image,
				"hostPort":       hostPort,
				"ports":          candidates,
				"portsText":      strings.Join(portParts, ", "),
				"status":         c.Status,
				"lanUrl":         lanURL,
				"networkMode":    netMode,
				"composeProject": composeProj,
			})
		}
		sort.Slice(list, func(i, j int) bool {
			ni, _ := list[i]["name"].(string)
			nj, _ := list[j]["name"].(string)
			return strings.ToLower(ni) < strings.ToLower(nj)
		})
		return list, nil
	}
	if lastErr == nil {
		lastErr = errors.New("docker socket unavailable")
	}
	return nil, lastErr
}

func handleDockerContainers(w http.ResponseWriter, r *http.Request) {
	lanIP := getLanIp()
	if list, err := queryDockerViaSocket(lanIP); err == nil {
		sendJSON(w, 200, map[string]any{"success": true, "containers": list})
		return
	}
	cmd := exec.Command("docker", "ps", "--format", `{"name":"{{.Names}}","image":"{{.Image}}","ports":"{{.Ports}}","status":"{{.Status}}"}`)
	out, err := cmd.Output()
	if err != nil {
		sendJSON(w, 200, map[string]any{"success": true, "containers": []any{}})
		return
	}
	rePort := regexp.MustCompile(`(?:0\.0\.0\.0|:::|\[::\]):(\d+)->`)
	reRaw := regexp.MustCompile(`(\d+)/tcp`)
	var list []map[string]any
	for _, line := range strings.Split(string(out), "\n") {
		line = strings.TrimSpace(line)
		if line == "" {
			continue
		}
		var raw map[string]string
		if json.Unmarshal([]byte(line), &raw) != nil {
			continue
		}
		hostPort := ""
		if m := rePort.FindStringSubmatch(raw["ports"]); len(m) > 1 {
			hostPort = m[1]
		} else if m := reRaw.FindStringSubmatch(raw["ports"]); len(m) > 1 {
			hostPort = m[1]
		}
		lanURL := ""
		if hostPort != "" {
			lanURL = fmt.Sprintf("http://%s:%s", lanIP, hostPort)
		}
		list = append(list, map[string]any{
			"name":      raw["name"],
			"image":     raw["image"],
			"hostPort":  hostPort,
			"portsText": raw["ports"],
			"status":    raw["status"],
			"lanUrl":    lanURL,
		})
	}
	if list == nil {
		list = []map[string]any{}
	}
	sendJSON(w, 200, map[string]any{"success": true, "containers": list})
}

func handleFetchOnlineImage(w http.ResponseWriter, r *http.Request) {
	body, err := parseJSONBody(r)
	if err != nil {
		sendJSON(w, 400, map[string]any{"success": false, "message": err.Error()})
		return
	}
	rawURL := strVal(body, "url")
	if rawURL == "" {
		sendJSON(w, 400, map[string]any{"success": false, "message": "缺少图片 URL 参数"})
		return
	}
	if strings.HasPrefix(rawURL, "data:image/") {
		sendJSON(w, 200, map[string]any{"success": true, "dataUrl": rawURL})
		return
	}
	if !strings.HasPrefix(strings.ToLower(rawURL), "http://") && !strings.HasPrefix(strings.ToLower(rawURL), "https://") {
		rawURL = "http://" + rawURL
	}
	ct, buf, err := fetchImageWithMirror(rawURL)
	if err != nil {
		sendJSON(w, 400, map[string]any{"success": false, "message": "抓取在线图片失败: " + err.Error()})
		return
	}
	dataURL := fmt.Sprintf("data:%s;base64,%s", ct, base64.StdEncoding.EncodeToString(buf))
	sendJSON(w, 200, map[string]any{"success": true, "dataUrl": dataURL})
}

func handleFetchFavicon(w http.ResponseWriter, r *http.Request) {
	body, err := parseJSONBody(r)
	if err != nil {
		sendJSON(w, 400, map[string]any{"success": false, "message": err.Error()})
		return
	}
	input := strings.TrimLeft(strVal(body, "url"), ":")
	title := strings.TrimSpace(strVal(body, "title"))
	if input == "" && title == "" {
		sendJSON(w, 400, map[string]any{"success": false, "message": "请先填写应用名称或地址端口"})
		return
	}
	lanIP := getLanIp()
	var hosts []string
	if input != "" {
		if _, err := strconv.Atoi(input); err == nil {
			hosts = []string{"http://127.0.0.1:" + input, "http://" + lanIP + ":" + input, "https://127.0.0.1:" + input}
		} else {
			u := input
			if !strings.HasPrefix(strings.ToLower(u), "http://") && !strings.HasPrefix(strings.ToLower(u), "https://") {
				u = "http://" + u
			}
			hosts = []string{u}
		}
	}

	reLink := regexp.MustCompile(`(?i)<link[^>]+(?:icon|apple-touch-icon|shortcut)[^>]*>`)
	reHref := regexp.MustCompile(`(?i)href=["']?([^"'\s>]+)["']?`)

	for _, h := range hosts {
		parsed, err := url.Parse(h)
		if err != nil {
			continue
		}
		baseURL := parsed.Scheme + "://" + parsed.Host
		var candidates []string
		if _, pageBuf, err := httpGetBytes(h); err == nil {
			html := string(pageBuf)
			for _, tag := range reLink.FindAllString(html, -1) {
				if m := reHref.FindStringSubmatch(tag); len(m) > 1 {
					if ref, err := url.Parse(m[1]); err == nil {
						candidates = append(candidates, parsed.ResolveReference(ref).String())
					}
				}
			}
		}
		for _, suffix := range []string{"/logo.svg", "/logo.png", "/favicon.svg", "/favicon.png", "/apple-touch-icon.png", "/favicon.ico"} {
			candidates = append(candidates, baseURL+suffix)
		}
		for _, cURL := range candidates {
			if ct, buf, err := httpGetBytes(cURL); err == nil {
				if mime := isValidImageBuffer(buf, ct); mime != "" {
					dataURL := fmt.Sprintf("data:%s;base64,%s", mime, base64.StdEncoding.EncodeToString(buf))
					sendJSON(w, 200, map[string]any{"success": true, "dataUrl": dataURL, "source": "site"})
					return
				}
			}
		}
	}

	// 目标地址抓不到时，自动回退到内置 IconStation 图标库按应用名称匹配
	if title != "" {
		matched := searchIconstation(title, "", 5)
		for _, item := range matched {
			if mime, buf, err := fetchImageWithMirror(item["url"]); err == nil {
				dataURL := fmt.Sprintf("data:%s;base64,%s", mime, base64.StdEncoding.EncodeToString(buf))
				sendJSON(w, 200, map[string]any{
					"success":     true,
					"dataUrl":     dataURL,
					"source":      "iconstation",
					"matchedName": item["name"],
				})
				return
			}
		}
	}
	sendJSON(w, 400, map[string]any{"success": false, "message": "未能抓取到图标，可在「图标库」搜索或上传本地图片"})
}

const (
	nativeNasRoot        = "/ugreen/.config/.nas"
	nativeShortcutImgDir = "/ugreen/static/shortcut"
	ugdeskModulePrefix   = "docker88880000"
)

type nativeUserDir struct {
	uid string
	dir string
}

var nativeSyncMu sync.Mutex

func getNativeUserDirs() []nativeUserDir {
	entries, err := os.ReadDir(nativeNasRoot)
	if err != nil {
		return nil
	}
	var out []nativeUserDir
	for _, e := range entries {
		if e.Type()&os.ModeSymlink != 0 || !e.IsDir() {
			continue
		}
		name := e.Name()
		isNum := name != ""
		for _, r := range name {
			if r < '0' || r > '9' {
				isNum = false
				break
			}
		}
		if !isNum {
			continue
		}
		userDir := filepath.Join(nativeNasRoot, name)
		deskDir := filepath.Join(userDir, "desktop")
		if info, err := os.Stat(deskDir); err == nil && info.IsDir() {
			out = append(out, nativeUserDir{uid: name, dir: userDir})
		}
	}
	return out
}

func isDirWritable(dir string) bool {
	probe := filepath.Join(dir, ".ugdesk_probe")
	if err := os.WriteFile(probe, []byte("ok"), 0644); err != nil {
		return false
	}
	_ = os.Remove(probe)
	return true
}

func isNativeSyncReady() bool {
	if info, err := os.Stat(nativeShortcutImgDir); err != nil || !info.IsDir() {
		return false
	}
	if !isDirWritable(nativeShortcutImgDir) {
		return false
	}
	for _, u := range getNativeUserDirs() {
		if isDirWritable(filepath.Join(u.dir, "desktop")) {
			return true
		}
	}
	return false
}

func parseLanTarget(raw string) (string, string, bool) {
	clean := strings.TrimPrefix(strings.TrimSpace(raw), ":")
	re := regexp.MustCompile(`^(\d+)(/.*)?$`)
	if m := re.FindStringSubmatch(clean); len(m) > 1 {
		pNum, err := strconv.Atoi(m[1])
		if err == nil && isValidPortNum(pNum) {
			return m[1], m[2], true
		}
	}
	return "", "", false
}

func resolveIconSourceFile(item map[string]any, id int) string {
	candidates := []string{
		filepath.Join(imgDir, fmt.Sprintf("%d.png", id)),
	}
	lanPic := strVal(item, "fndata_LanPic")
	if strings.HasPrefix(lanPic, "/api/img/") {
		candidates = append(candidates, filepath.Join(imgDir, filepath.Base(strings.TrimPrefix(lanPic, "/api/img/"))))
	} else if strings.HasPrefix(lanPic, "/deskdata/img/") {
		candidates = append(candidates, filepath.Join(imgDir, filepath.Base(strings.TrimPrefix(lanPic, "/deskdata/img/"))))
	}
	for _, p := range candidates {
		if info, err := os.Stat(p); err == nil && !info.IsDir() && info.Size() > 0 {
			return p
		}
	}
	return ""
}

func buildAccessCtrlPayload(item map[string]any, moduleName, iconWebPath string) map[string]any {
	id := intVal(item, "id", 0)
	title := strVal(item, "fndata_Title")
	openInPage := intVal(item, "OpenInPage", 0)
	protoMode := intVal(item, "fndata_Protocol", 0)
	lanRaw := strVal(item, "fndata_Lan")
	wanRaw := strVal(item, "fndata_Wan")

	port, urlPath, isDirectPort := parseLanTarget(lanRaw)
	openType := ""
	if openInPage == 1 {
		openType = "inner"
	}

	targetPort := "10005"
	httpsEnable := true
	httpsPort := "10006"
	targetPath := fmt.Sprintf("/go/%d", id)
	dockerPortStr := "10005"
	numericPort := 10005

	if isDirectPort && wanRaw == "" {
		targetPort = port
		targetPath = urlPath
		dockerPortStr = port
		if n, err := strconv.Atoi(port); err == nil {
			numericPort = n
		}
		if protoMode == 2 {
			httpsEnable = true
			httpsPort = port
		} else {
			httpsEnable = false
			httpsPort = ""
		}
	}

	makePortRule := func(linkType int) map[string]any {
		return map[string]any{
			"linkType":            linkType,
			"accessType":          1,
			"portAppAccess":       map[string]any{"httpsEnable": httpsEnable, "httpsPort": httpsPort, "port": targetPort, "urlPath": targetPath, "linkType": linkType},
			"portalAppAccess":     nil,
			"uglinkAccess":        nil,
			"dockerAccess":        nil,
			"disableRemoteAccess": nil,
			"isAuthRequired":      false,
		}
	}
	makeDockerRule := func(linkType int) map[string]any {
		return map[string]any{
			"linkType":            linkType,
			"accessType":          4,
			"portAppAccess":       nil,
			"portalAppAccess":     nil,
			"uglinkAccess":        nil,
			"dockerAccess":        map[string]any{"port": dockerPortStr},
			"disableRemoteAccess": nil,
			"isAuthRequired":      false,
		}
	}

	return map[string]any{
		"module_name": moduleName,
		"type":        101,
		"name":        title,
		"icon":        iconWebPath,
		"appId":       "",
		"containerId": "",
		"port":        numericPort,
		"iconData":    "",
		"accessCtrl": map[string]any{
			"accessType":         0,
			"isAuthRequired":     false,
			"urlAppAccesses":     nil,
			"gateWayAppAccesses": nil,
			"supports":           []string{"pc", "app"},
			"jumpInfo":           nil,
		},
		"accessCtrlV2": map[string]any{
			"rules": []map[string]any{
				makeDockerRule(1),
				makeDockerRule(3),
				makePortRule(4),
				makePortRule(2),
			},
			"supports": []string{"pc", "app"},
			"openType": openType,
		},
	}
}

func backupFileOnce(src string) {
	bak := src + ".ugdesk.bak"
	if _, err := os.Stat(bak); err == nil {
		return
	}
	if data, err := os.ReadFile(src); err == nil {
		_ = os.WriteFile(bak, data, 0644)
	}
}

func updateStringSortFile(sortPath string, keepSet map[string]bool, orderedModules []string) {
	data, err := os.ReadFile(sortPath)
	if err != nil {
		return
	}
	backupFileOnce(sortPath)
	var arr []string
	if json.Unmarshal(data, &arr) != nil {
		return
	}
	filtered := make([]string, 0, len(arr)+len(orderedModules))
	present := make(map[string]bool, len(arr))
	for _, id := range arr {
		if strings.HasPrefix(id, ugdeskModulePrefix) && !keepSet[id] {
			continue
		}
		filtered = append(filtered, id)
		present[id] = true
	}
	for _, mod := range orderedModules {
		if !present[mod] {
			filtered = append(filtered, mod)
			present[mod] = true
		}
	}
	if out, err := json.MarshalIndent(filtered, "", "  "); err == nil {
		_ = os.WriteFile(sortPath, out, 0644)
	}
}

func updateDesktopSortFiles(userDir string, keepSet map[string]bool, orderedModules []string) {
	// 1. desktop_sort.json & mobile_sort.json ([]string)
	updateStringSortFile(filepath.Join(userDir, "desktop_sort.json"), keepSet, orderedModules)
	updateStringSortFile(filepath.Join(userDir, "mobile_sort.json"), keepSet, orderedModules)

	// 2. desktop_group_sort.json ([]map[string]any)
	groupPath := filepath.Join(userDir, "desktop_group_sort.json")
	if data, err := os.ReadFile(groupPath); err == nil {
		backupFileOnce(groupPath)
		var arr []map[string]any
		if json.Unmarshal(data, &arr) == nil {
			present := make(map[string]bool)
			var filterGroup func(items []map[string]any) []map[string]any
			filterGroup = func(items []map[string]any) []map[string]any {
				res := make([]map[string]any, 0, len(items))
				for _, node := range items {
					idStr, _ := node["id"].(string)
					if strings.HasPrefix(idStr, ugdeskModulePrefix) && !keepSet[idStr] {
						continue
					}
					if idStr != "" {
						present[idStr] = true
					}
					for _, childKey := range []string{"children", "apps", "list"} {
						if rawChildren, ok := node[childKey].([]any); ok {
							var childMaps []map[string]any
							for _, rc := range rawChildren {
								if cm, ok := rc.(map[string]any); ok {
									childMaps = append(childMaps, cm)
								}
							}
							node[childKey] = filterGroup(childMaps)
						}
					}
					res = append(res, node)
				}
				return res
			}
			filtered := filterGroup(arr)
			for _, mod := range orderedModules {
				if !present[mod] {
					filtered = append(filtered, map[string]any{"id": mod})
					present[mod] = true
				}
			}
			if out, err := json.MarshalIndent(filtered, "", "  "); err == nil {
				_ = os.WriteFile(groupPath, out, 0644)
			}
		}
	}
}

func syncNativeShortcuts() (int, error) {
	nativeSyncMu.Lock()
	defer nativeSyncMu.Unlock()

	userDirs := getNativeUserDirs()
	if len(userDirs) == 0 {
		return 0, errors.New("未找到绿联桌面用户配置目录")
	}
	if info, err := os.Stat(nativeShortcutImgDir); err != nil || !info.IsDir() {
		return 0, errors.New("未找到绿联快捷方式图标目录")
	}

	icons := readIcons()
	var enabledIcons []map[string]any
	for _, it := range icons {
		if intVal(it, "enable", 1) != 0 && !boolVal(it, "nativeInstalled") {
			enabledIcons = append(enabledIcons, it)
		}
	}

	syncedCount := 0
	for _, u := range userDirs {
		deskDir := filepath.Join(u.dir, "desktop")
		keepSet := make(map[string]bool, len(enabledIcons))
		keepImgs := make(map[string]bool, len(enabledIcons))
		orderedModules := make([]string, 0, len(enabledIcons))

		for _, item := range enabledIcons {
			id := intVal(item, "id", 0)
			if id <= 0 {
				continue
			}
			moduleName := fmt.Sprintf("%s%05d", ugdeskModulePrefix, id)
			keepSet[moduleName] = true
			orderedModules = append(orderedModules, moduleName)

			stamp := intVal(item, "updatedAt", 0)
			if stamp <= 0 {
				stamp = int(time.Now().Unix())
			}
			iconWebPath := ""
			if srcImg := resolveIconSourceFile(item, id); srcImg != "" {
				imgName := fmt.Sprintf("%s_%s_%d.png", u.uid, moduleName, stamp)
				dstImg := filepath.Join(nativeShortcutImgDir, imgName)
				if buf, err := os.ReadFile(srcImg); err == nil && len(buf) > 0 {
					if err := os.WriteFile(dstImg, buf, 0644); err == nil {
						iconWebPath = "/ugreen/static/shortcut/" + imgName
						keepImgs[imgName] = true
					}
				}
			}

			payload := buildAccessCtrlPayload(item, moduleName, iconWebPath)
			jsonBytes, err := json.Marshal(payload)
			if err != nil {
				continue
			}
			acPath := filepath.Join(deskDir, moduleName+".accessctrl")
			if err := os.WriteFile(acPath, jsonBytes, 0755); err != nil {
				return syncedCount, err
			}
			mobileDir := filepath.Join(u.dir, "mobile")
			if info, err := os.Stat(mobileDir); err == nil && info.IsDir() {
				_ = os.WriteFile(filepath.Join(mobileDir, moduleName+".shortcut"), []byte{}, 0755)
			}
		}

		// 清理已移除的 .accessctrl 与手机端 .shortcut
		if entries, err := os.ReadDir(deskDir); err == nil {
			for _, e := range entries {
				name := e.Name()
				if strings.HasPrefix(name, ugdeskModulePrefix) && strings.HasSuffix(name, ".accessctrl") {
					mod := strings.TrimSuffix(name, ".accessctrl")
					if !keepSet[mod] {
						_ = os.Remove(filepath.Join(deskDir, name))
					}
				}
			}
		}
		mobileDir := filepath.Join(u.dir, "mobile")
		if entries, err := os.ReadDir(mobileDir); err == nil {
			for _, e := range entries {
				name := e.Name()
				if strings.HasPrefix(name, ugdeskModulePrefix) && strings.HasSuffix(name, ".shortcut") {
					mod := strings.TrimSuffix(name, ".shortcut")
					if !keepSet[mod] {
						_ = os.Remove(filepath.Join(mobileDir, name))
					}
				}
			}
		}
		// 清理旧版本图片
		imgPrefix := u.uid + "_" + ugdeskModulePrefix
		if entries, err := os.ReadDir(nativeShortcutImgDir); err == nil {
			for _, e := range entries {
				name := e.Name()
				if strings.HasPrefix(name, imgPrefix) && !keepImgs[name] {
					_ = os.Remove(filepath.Join(nativeShortcutImgDir, name))
				}
			}
		}

		updateDesktopSortFiles(u.dir, keepSet, orderedModules)
		syncedCount = len(orderedModules)
	}
	return syncedCount, nil
}

func clearNativeShortcuts() error {
	nativeSyncMu.Lock()
	defer nativeSyncMu.Unlock()

	userDirs := getNativeUserDirs()
	if len(userDirs) == 0 {
		return errors.New("未找到绿联桌面用户配置目录")
	}
	emptySet := make(map[string]bool)
	for _, u := range userDirs {
		deskDir := filepath.Join(u.dir, "desktop")
		if entries, err := os.ReadDir(deskDir); err == nil {
			for _, e := range entries {
				name := e.Name()
				if strings.HasPrefix(name, ugdeskModulePrefix) && strings.HasSuffix(name, ".accessctrl") {
					_ = os.Remove(filepath.Join(deskDir, name))
				}
			}
		}
		mobileDir := filepath.Join(u.dir, "mobile")
		if entries, err := os.ReadDir(mobileDir); err == nil {
			for _, e := range entries {
				name := e.Name()
				if strings.HasPrefix(name, ugdeskModulePrefix) && strings.HasSuffix(name, ".shortcut") {
					_ = os.Remove(filepath.Join(mobileDir, name))
				}
			}
		}
		imgPrefix := u.uid + "_" + ugdeskModulePrefix
		if entries, err := os.ReadDir(nativeShortcutImgDir); err == nil {
			for _, e := range entries {
				if strings.HasPrefix(e.Name(), imgPrefix) {
					_ = os.Remove(filepath.Join(nativeShortcutImgDir, e.Name()))
				}
			}
		}
		updateDesktopSortFiles(u.dir, emptySet, nil)
	}
	return nil
}

func handleGoRedirect(w http.ResponseWriter, r *http.Request) {
	idStr := strings.TrimPrefix(r.URL.Path, "/go/")
	id, err := strconv.Atoi(strings.TrimSpace(idStr))
	if err != nil || id <= 0 {
		http.NotFound(w, r)
		return
	}
	var target map[string]any
	for _, it := range readIcons() {
		if intVal(it, "id", 0) == id {
			target = it
			break
		}
	}
	if target == nil {
		http.NotFound(w, r)
		return
	}
	itemJSON, _ := json.Marshal(target)
	lanIP := getLanIp()
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	fmt.Fprintf(w, `<!DOCTYPE html><html><head><meta charset="utf-8"><title>正在跳转...</title></head><body><script>
(function(){
  var item = %s;
  var lanIp = %q;
  var h = window.location.hostname || lanIp;
  var isLan = !h || h === "localhost" || h === "127.0.0.1" || h === lanIp || /^(192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/.test(h) || /\.(local|lan|home\.arpa)$/i.test(h);
  var rawLan = String(item.fndata_Lan || "").trim();
  var rawWan = String(item.fndata_Wan || "").trim();
  var target = isLan ? (rawLan || rawWan) : (rawWan || rawLan);
  if (!target) { document.body.textContent = "未配置访问地址"; return; }
  var up = Number(item.fndata_Protocol);
  var proto = up === 2 ? "https" : (up === 1 ? "http" : (window.location.protocol === "https:" ? "https" : "http"));
  var clean = target.replace(/^:/, "");
  var m = clean.match(/^(\d+)(\/.*)?$/);
  var finalUrl = m ? (proto + "://" + ((h === "localhost" || h === "127.0.0.1") && lanIp ? lanIp : h) + ":" + m[1] + (m[2] || "")) : (/^https?:\/\//i.test(clean) ? clean : (proto + "://" + clean));
  window.location.replace(finalUrl);
})();
</script></body></html>`, string(itemJSON), lanIP)
}

func sanitizeAppSlug(title string, id int) string {
	var b strings.Builder
	for _, r := range strings.ToLower(title) {
		if (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9') {
			b.WriteRune(r)
			if b.Len() >= 16 {
				break
			}
		}
	}
	s := b.String()
	if len(s) < 2 {
		s = fmt.Sprintf("app%d", id)
	}
	return s
}

func yamlQuote(s string) string {
	s = strings.ReplaceAll(s, "\r", " ")
	s = strings.ReplaceAll(s, "\n", " ")
	s = strings.ReplaceAll(s, `"`, `\"`)
	return `"` + s + `"`
}

func findExecutable(candidates ...string) string {
	for _, p := range candidates {
		if p == "" {
			continue
		}
		if info, err := os.Stat(p); err == nil && !info.IsDir() {
			return p
		}
	}
	return ""
}

func resolveStubTarget(item map[string]any) (string, string) {
	rawLan := strings.TrimSpace(strVal(item, "fndata_Lan"))
	rawWan := strings.TrimSpace(strVal(item, "fndata_Wan"))
	raw := rawLan
	if raw == "" {
		raw = rawWan
	}
	if raw == "" {
		return "", ""
	}
	protoMode := intVal(item, "fndata_Protocol", 0)
	proto := "http"
	if protoMode == 2 {
		proto = "https"
	}
	if port, urlPath, ok := parseLanTarget(raw); ok {
		return fmt.Sprintf("%s://127.0.0.1:%s", proto, port), urlPath
	}
	if !strings.HasPrefix(strings.ToLower(raw), "http://") && !strings.HasPrefix(strings.ToLower(raw), "https://") {
		raw = proto + "://" + raw
	}
	u, err := url.Parse(raw)
	if err != nil || u.Host == "" {
		return "", ""
	}
	initPath := u.Path
	if initPath == "/" {
		initPath = ""
	}
	if u.RawQuery != "" {
		initPath += "?" + u.RawQuery
	}
	return u.Scheme + "://" + u.Host, initPath
}

func hasUgcli() bool {
	if findExecutable(filepath.Join(installDir, "bin", "ugcli"), "/tmp/ugcli-cache/ugcli") != "" {
		return true
	}
	_, err := exec.LookPath("ugcli")
	return err == nil
}

func buildIconUpkBytes(target map[string]any, id int) (string, string, string, []byte, error) {
	ugcliPath := findExecutable(
		filepath.Join(installDir, "bin", "ugcli"),
		"/tmp/ugcli-cache/ugcli",
	)
	if ugcliPath == "" {
		if lp, err := exec.LookPath("ugcli"); err == nil {
			ugcliPath = lp
		}
	}
	if ugcliPath == "" {
		return "", "", "", nil, errors.New("未找到 ugcli 打包工具，请重新安装最新版 UGDesk Lite")
	}

	stubPath := findExecutable(
		filepath.Join(installDir, "bin", "ugdesk-stub"),
		filepath.Join(filepath.Dir(os.Args[0]), "ugdesk-stub"),
	)
	if stubPath == "" {
		return "", "", "", nil, errors.New("未找到 ugdesk-stub 运行壳，请重新安装最新版 UGDesk Lite")
	}

	arch := runtime.GOARCH
	if arch != "amd64" && arch != "arm64" {
		arch = "amd64"
	}

	_ = os.MkdirAll(cacheDir, 0755)
	workDir, err := os.MkdirTemp(cacheDir, "upk-export-*")
	if err != nil {
		return "", "", "", nil, fmt.Errorf("创建临时目录失败: %v", err)
	}
	defer os.RemoveAll(workDir)
	_ = os.Chmod(workDir, 0755)

	commonDir := filepath.Join(workDir, "rootfs_common")
	commonWWW := filepath.Join(commonDir, "www")
	archBin := filepath.Join(workDir, "rootfs_"+arch, "bin")
	_ = os.MkdirAll(commonWWW, 0755)
	_ = os.MkdirAll(archBin, 0755)

	iconSrc := resolveIconSourceFile(target, id)
	if iconSrc == "" {
		iconSrc = findExecutable(filepath.Join(installDir, "icon.png"), filepath.Join(wwwDir, "favicon.ico"))
	}
	if iconSrc == "" {
		return "", "", "", nil, errors.New("缺少图标文件")
	}
	iconBytes, err := os.ReadFile(iconSrc)
	if err != nil {
		return "", "", "", nil, fmt.Errorf("读取图标失败: %v", err)
	}
	if err := os.WriteFile(filepath.Join(commonDir, "icon.png"), iconBytes, 0644); err != nil {
		return "", "", "", nil, fmt.Errorf("写入图标失败: %v", err)
	}

	stubBytes, err := os.ReadFile(stubPath)
	if err != nil {
		return "", "", "", nil, fmt.Errorf("读取守护壳失败: %v", err)
	}
	if err := os.WriteFile(filepath.Join(archBin, "ugdesk-stub"), stubBytes, 0755); err != nil {
		return "", "", "", nil, fmt.Errorf("写入守护壳失败: %v", err)
	}

	title := strVal(target, "fndata_Title")
	targetBase, initialPath := resolveStubTarget(target)
	targetBytes, _ := json.Marshal(map[string]string{
		"title":       title,
		"target":      targetBase,
		"initialPath": initialPath,
	})
	if err := os.WriteFile(filepath.Join(commonDir, "target.json"), targetBytes, 0644); err != nil {
		return "", "", "", nil, fmt.Errorf("写入目标配置失败: %v", err)
	}

	placeholderHTML := fmt.Sprintf(`<!DOCTYPE html><html><head><meta charset="UTF-8"><title>%s</title></head><body></body></html>`, title)
	if err := os.WriteFile(filepath.Join(commonWWW, "index.html"), []byte(placeholderHTML), 0644); err != nil {
		return "", "", "", nil, fmt.Errorf("写入入口页失败: %v", err)
	}

	slug := sanitizeAppSlug(title, id)
	appID := fmt.Sprintf("com.ugdesk.app.%s%d", slug, id)
	openType := "tab"
	if intVal(target, "OpenInPage", 0) == 1 {
		openType = "inner"
	}
	projectYAML := fmt.Sprintf(`spec_version: "2.1"
app_id: %s
version: 1.0.0
support_arch:
  - %s
supports:
  - pc
  - app
start_cmd: bin/ugdesk-stub
dynamic_port:
  - key: http
    protocol: tcp
    scope: loopback
    inject:
      - type: env
        name: PORT
proxy_path: "/"
open_type: %s
permissions:
  - NETWORK.ACCESS_INTERNET
tag_types:
  - utility
depend_fw_version: "1.18.0.0000"
i18n:
  en-US:
    name: %s
    description: %s
    author: UGDesk
  zh-CN:
    name: %s
    description: %s
    author: UGDesk
`, appID, arch, openType, yamlQuote(title), yamlQuote(title+" (Generated by UGDesk Lite)"), yamlQuote(title), yamlQuote(title+"（由 UGDesk Lite 生成的极简原生入口）"))
	if err := os.WriteFile(filepath.Join(workDir, "project.yaml"), []byte(projectYAML), 0644); err != nil {
		return "", "", "", nil, fmt.Errorf("写入 project.yaml 失败: %v", err)
	}

	buildNum := int(time.Now().Unix()%8999) + 1000
	cmd := exec.Command(ugcliPath, "pack", "--arch", arch, "--build", strconv.Itoa(buildNum))
	cmd.Dir = workDir
	cmd.Env = append(os.Environ(), "HOME="+workDir)
	if out, err := cmd.CombinedOutput(); err != nil {
		return "", "", "", nil, fmt.Errorf("ugcli 打包失败: %s", strings.TrimSpace(string(out)))
	}

	upkDir := filepath.Join(workDir, "build_dir", "pkgs", "upk")
	entries, err := os.ReadDir(upkDir)
	if err != nil {
		return "", "", "", nil, fmt.Errorf("读取打包产物失败: %v", err)
	}
	var upkFile string
	for _, e := range entries {
		if strings.HasSuffix(e.Name(), ".upk") {
			upkFile = filepath.Join(upkDir, e.Name())
			break
		}
	}
	if upkFile == "" {
		return "", "", "", nil, errors.New("未生成 .upk 文件")
	}
	upkBytes, err := os.ReadFile(upkFile)
	if err != nil {
		return "", "", "", nil, fmt.Errorf("读取 .upk 失败: %v", err)
	}
	return appID, slug, arch, upkBytes, nil
}

func handleExportUpk(w http.ResponseWriter, r *http.Request) {
	trimmed := strings.TrimPrefix(r.URL.Path, "/api/icons/")
	idStr := strings.TrimSuffix(trimmed, "/export-upk")
	id, err := strconv.Atoi(strings.TrimSpace(idStr))
	if err != nil || id <= 0 {
		sendJSON(w, 400, map[string]any{"success": false, "message": "非法的图标 ID"})
		return
	}

	var target map[string]any
	for _, it := range readIcons() {
		if intVal(it, "id", 0) == id {
			target = it
			break
		}
	}
	if target == nil {
		sendJSON(w, 404, map[string]any{"success": false, "message": "未找到对应的图标配置"})
		return
	}

	_, slug, arch, upkBytes, err := buildIconUpkBytes(target, id)
	if err != nil {
		sendJSON(w, 500, map[string]any{"success": false, "message": err.Error()})
		return
	}

	dlName := fmt.Sprintf("ugdesk_app_%s_%s.upk", slug, arch)
	w.Header().Set("Content-Type", "application/octet-stream")
	w.Header().Set("Content-Disposition", fmt.Sprintf(`attachment; filename="%s"`, dlName))
	w.Header().Set("Content-Length", strconv.Itoa(len(upkBytes)))
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(upkBytes)
}

func isDesktopMounted() bool {
	client := &http.Client{Timeout: 1500 * time.Millisecond}
	resp, err := client.Get("http://127.0.0.1:9999/desktop/")
	if err != nil {
		return false
	}
	defer resp.Body.Close()
	buf, err := io.ReadAll(io.LimitReader(resp.Body, 512*1024))
	if err != nil {
		return false
	}
	return strings.Contains(string(buf), "ugdesk-desktop-inject")
}

func serveImageSafe(w http.ResponseWriter, r *http.Request, relName string) {
	cleanName := filepath.Base(relName)
	if cleanName == "." || cleanName == ".." || cleanName == "" || strings.Contains(relName, "..") {
		http.Error(w, "Forbidden", http.StatusForbidden)
		return
	}
	fullPath := filepath.Join(imgDir, cleanName)
	w.Header().Set("Cache-Control", "no-cache, must-revalidate")
	w.Header().Set("Access-Control-Allow-Origin", "*")
	http.ServeFile(w, r, fullPath)
}

func main() {
	initPaths()
	fileServer := http.FileServer(http.Dir(wwwDir))

	mux := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodOptions {
			w.Header().Set("Access-Control-Allow-Origin", "*")
			w.Header().Set("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS")
			w.Header().Set("Access-Control-Allow-Headers", "Content-Type, Authorization, x-auth-token")
			w.WriteHeader(http.StatusNoContent)
			return
		}

		p := r.URL.Path
		isPublic := (p == "/api/status" && r.Method == http.MethodGet) ||
			(p == "/api/desktop-status" && r.Method == http.MethodGet) ||
			(p == "/api/icons" && r.Method == http.MethodGet) ||
			(p == "/api/iconstation/img" && r.Method == http.MethodGet) ||
			(strings.HasPrefix(p, "/api/img/") && r.Method == http.MethodGet) ||
			(p == "/api/login" && r.Method == http.MethodPost)

		if strings.HasPrefix(p, "/api/") && !isPublic && hasPassword() {
			if !verifyAuthToken(getRequestToken(r)) {
				sendJSON(w, 401, map[string]any{"success": false, "message": "未登录或登录已过期"})
				return
			}
		}

		switch {
		case p == "/api/status" && r.Method == http.MethodGet:
			sendJSON(w, 200, map[string]any{
				"success": true, "ready": true,
				"version": currentFullVersion(), "build": normalizedAppBuild(),
				"platform": "ugos-pro", "arch": runtime.GOARCH, "canPackUpk": hasUgcli(),
				"hasPassword": hasPassword(),
				"appName": "com.danborad.ugdesk", "lanIp": getLanIp(),
			})
		case p == "/api/desktop-status" && r.Method == http.MethodGet:
			if isNativeSyncReady() {
				sendJSON(w, 200, map[string]any{"success": true, "injected": true, "hasBackup": true, "mode": "native-shortcut"})
			} else {
				mounted := isDesktopMounted()
				sendJSON(w, 200, map[string]any{"success": true, "injected": mounted, "hasBackup": mounted, "mode": "web-inject"})
			}
		case p == "/api/apply-desktop" && r.Method == http.MethodPost:
			if isNativeSyncReady() {
				cnt, err := syncNativeShortcuts()
				if err != nil {
					sendJSON(w, 500, map[string]any{"success": false, "injected": false, "message": "同步原生快捷方式失败: " + err.Error()})
					return
				}
				sendJSON(w, 200, map[string]any{"success": true, "injected": true, "count": cnt, "message": fmt.Sprintf("已同步 %d 个绿联原生桌面快捷方式，刷新桌面即可生效！", cnt)})
				return
			}
			mounted := isDesktopMounted()
			if mounted {
				sendJSON(w, 200, map[string]any{"success": true, "injected": true, "message": "绿联桌面已立即同步生效！"})
			} else {
				sendJSON(w, 400, map[string]any{"success": false, "injected": false, "message": "绿联桌面尚未挂载注入脚本，请在宿主机完成一次性挂载"})
			}
		case p == "/api/restore-desktop" && r.Method == http.MethodPost:
			if isNativeSyncReady() {
				if err := clearNativeShortcuts(); err != nil {
					sendJSON(w, 500, map[string]any{"success": false, "message": "清理失败: " + err.Error()})
					return
				}
				sendJSON(w, 200, map[string]any{"success": true, "injected": true, "message": "已安全清理全部 UGDesk Lite 原生桌面快捷方式！"})
				return
			}
			sendJSON(w, 400, map[string]any{"success": false, "message": "绿联应用运行在只读沙盒中无法直接还原系统文件，请在 SSH 执行一键还原命令恢复 /ugreen/@appstore/com.ugreen.desktop/www/index.html.ugdesk.bak"})
		case strings.HasPrefix(p, "/go/") && r.Method == http.MethodGet:
			handleGoRedirect(w, r)
		case p == "/api/login" && r.Method == http.MethodPost:
			body, err := parseJSONBody(r)
			if err != nil {
				sendJSON(w, 400, map[string]any{"success": false, "message": err.Error()})
				return
			}
			pwd := strVal(body, "password")
			if !hasPassword() {
				if pwd != "" {
					_ = setPassword(pwd)
				}
				sendJSON(w, 200, map[string]any{"success": true, "message": "初始密码设置成功", "token": createAuthToken()})
				return
			}
			if verifyPassword(pwd) {
				sendJSON(w, 200, map[string]any{"success": true, "message": "登录成功", "token": createAuthToken()})
				return
			}
			sendJSON(w, 401, map[string]any{"success": false, "message": "管理密码错误"})
		case p == "/api/change-password" && r.Method == http.MethodPost:
			body, err := parseJSONBody(r)
			if err != nil {
				sendJSON(w, 400, map[string]any{"success": false, "message": err.Error()})
				return
			}
			if hasPassword() && !verifyPassword(strVal(body, "oldPassword")) {
				sendJSON(w, 400, map[string]any{"success": false, "message": "原密码不正确"})
				return
			}
			np := strVal(body, "newPassword")
			if np == "" {
				sendJSON(w, 400, map[string]any{"success": false, "message": "新密码不能为空"})
				return
			}
			_ = setPassword(np)
			sendJSON(w, 200, map[string]any{"success": true, "message": "管理密码已更新"})
		case p == "/api/icons" && r.Method == http.MethodGet:
			handleIconsGet(w, r)
		case p == "/api/icons" && r.Method == http.MethodPost:
			handleIconsPost(w, r)
		case p == "/api/ugos-config" && r.Method == http.MethodGet:
			handleUgosConfigGet(w, r)
		case p == "/api/ugos-config" && r.Method == http.MethodPost:
			handleUgosConfigPost(w, r)
		case p == "/api/ugos-config/test" && r.Method == http.MethodPost:
			handleUgosConfigTest(w, r)
		case p == "/api/self-update/check" && r.Method == http.MethodGet:
			handleSelfUpdateCheck(w, r)
		case p == "/api/self-update/apply" && r.Method == http.MethodPost:
			handleSelfUpdateApply(w, r)
		case strings.HasPrefix(p, "/api/icons/") && strings.HasSuffix(p, "/export-upk") && r.Method == http.MethodGet:
			handleExportUpk(w, r)
		case strings.HasPrefix(p, "/api/icons/") && strings.HasSuffix(p, "/install-upk") && r.Method == http.MethodPost:
			handleInstallIconUpk(w, r)
		case strings.HasPrefix(p, "/api/icons/") && strings.HasSuffix(p, "/uninstall-upk") && r.Method == http.MethodPost:
			handleUninstallIconUpk(w, r)
		case strings.HasPrefix(p, "/api/icons/") && r.Method == http.MethodDelete:
			handleIconsDelete(w, r)
		case p == "/api/docker/containers" && r.Method == http.MethodGet:
			handleDockerContainers(w, r)
		case p == "/api/fetch-online-image" && r.Method == http.MethodPost:
			handleFetchOnlineImage(w, r)
		case p == "/api/fetch-favicon" && r.Method == http.MethodPost:
			handleFetchFavicon(w, r)
		case p == "/api/iconstation/search" && r.Method == http.MethodGet:
			handleIconstationSearch(w, r)
		case p == "/api/iconstation/img" && r.Method == http.MethodGet:
			handleIconstationImg(w, r)
		case strings.HasPrefix(p, "/api/img/") && (r.Method == http.MethodGet || r.Method == http.MethodHead):
			serveImageSafe(w, r, strings.TrimPrefix(p, "/api/img/"))
		case strings.HasPrefix(p, "/deskdata/img/") && (r.Method == http.MethodGet || r.Method == http.MethodHead):
			serveImageSafe(w, r, strings.TrimPrefix(p, "/deskdata/img/"))
		default:
			fileServer.ServeHTTP(w, r)
		}
	})

	addr := "0.0.0.0:" + port
	go patchAllManagedNginxProxies()
	log.Printf("[UGDesk Lite] Go 原生服务已启动: %s (data=%s, www=%s)\n", addr, dataDir, wwwDir)
	log.Fatal(http.ListenAndServe(addr, mux))
}
