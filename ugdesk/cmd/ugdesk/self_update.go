package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"regexp"
	"runtime"
	"strconv"
	"strings"
	"time"
)

// appBuild 可在编译时通过 -ldflags "-X main.appBuild=20" 注入，保持与 UPK 构建号一致
var appBuild = "0020"

func normalizedAppBuild() string {
	s := strings.TrimSpace(appBuild)
	if n, err := strconv.Atoi(s); err == nil && n > 0 {
		return fmt.Sprintf("%04d", n)
	}
	if s == "" {
		return "0020"
	}
	return s
}

func currentFullVersion() string {
	return "1.0.0." + normalizedAppBuild()
}

type githubReleaseAsset struct {
	Name               string `json:"name"`
	Size               int64  `json:"size"`
	BrowserDownloadURL string `json:"browser_download_url"`
}

type githubReleaseResp struct {
	TagName string               `json:"tag_name"`
	Name    string               `json:"name"`
	Body    string               `json:"body"`
	Assets  []githubReleaseAsset `json:"assets"`
}

type selfUpdateInfo struct {
	CurrentVersion string `json:"currentVersion"`
	CurrentBuild   int    `json:"currentBuild"`
	LatestVersion  string `json:"latestVersion"`
	LatestBuild    int    `json:"latestBuild"`
	HasUpdate      bool   `json:"hasUpdate"`
	Arch           string `json:"arch"`
	ReleaseTag     string `json:"releaseTag"`
	AssetName      string `json:"assetName"`
	AssetURL       string `json:"assetUrl"`
	AssetSize      int64  `json:"assetSize"`
}

func httpGetWithTimeout(rawURL string, timeout time.Duration, maxBytes int64) ([]byte, error) {
	client := &http.Client{
		Timeout: timeout,
		Transport: &http.Transport{
			DialContext: (&net.Dialer{
				Timeout: 6 * time.Second,
			}).DialContext,
			TLSHandshakeTimeout:   6 * time.Second,
			ResponseHeaderTimeout: 8 * time.Second,
		},
	}
	req, err := http.NewRequest(http.MethodGet, rawURL, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("User-Agent", "UGDesk-Lite/"+currentFullVersion())
	req.Header.Set("Accept", "application/vnd.github+json")
	resp, err := client.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil, fmt.Errorf("HTTP %d", resp.StatusCode)
	}
	return io.ReadAll(io.LimitReader(resp.Body, maxBytes))
}

func fetchLatestRelease() (*githubReleaseResp, error) {
	const apiURL = "https://api.github.com/repos/Danborad/Fndesk-lite/releases/latest"
	candidates := []string{
		apiURL,
		"https://ghfast.top/" + apiURL,
		"https://mirror.ghproxy.com/" + apiURL,
	}
	var lastErr error
	for _, u := range candidates {
		raw, err := httpGetWithTimeout(u, 15*time.Second, 2*1024*1024)
		if err != nil {
			lastErr = err
			continue
		}
		var rel githubReleaseResp
		if err := json.Unmarshal(raw, &rel); err == nil && len(rel.Assets) > 0 {
			return &rel, nil
		}
		lastErr = errors.New("解析 GitHub Release 数据失败")
	}
	if lastErr == nil {
		lastErr = errors.New("无法连接 GitHub Releases")
	}
	return nil, lastErr
}

func checkSelfUpdate() (*selfUpdateInfo, error) {
	rel, err := fetchLatestRelease()
	if err != nil {
		return nil, err
	}
	arch := runtime.GOARCH
	if arch != "amd64" && arch != "arm64" {
		arch = "amd64"
	}
	reAsset := regexp.MustCompile(`^ugdesk_(\d+\.\d+\.\d+)\.(\d+)_` + regexp.QuoteMeta(arch) + `\.upk$`)

	curBuild, _ := strconv.Atoi(normalizedAppBuild())
	info := &selfUpdateInfo{
		CurrentVersion: currentFullVersion(),
		CurrentBuild:   curBuild,
		LatestVersion:  currentFullVersion(),
		LatestBuild:    curBuild,
		Arch:           arch,
		ReleaseTag:     rel.TagName,
	}

	for _, a := range rel.Assets {
		m := reAsset.FindStringSubmatch(a.Name)
		if len(m) != 3 {
			continue
		}
		bNum, _ := strconv.Atoi(m[2])
		if bNum >= info.LatestBuild || info.AssetURL == "" {
			info.LatestBuild = bNum
			info.LatestVersion = fmt.Sprintf("%s.%04d", m[1], bNum)
			info.AssetName = a.Name
			info.AssetURL = a.BrowserDownloadURL
			info.AssetSize = a.Size
		}
	}
	if info.AssetURL == "" {
		return nil, fmt.Errorf("未在最新 Release 中找到 %s 架构的安装包", arch)
	}
	info.HasUpdate = info.LatestBuild > curBuild
	return info, nil
}

func downloadUpkWithMirror(rawURL string) ([]byte, error) {
	candidates := []string{
		rawURL,
		"https://ghfast.top/" + rawURL,
		"https://mirror.ghproxy.com/" + rawURL,
	}
	var lastErr error
	for _, u := range candidates {
		raw, err := httpGetWithTimeout(u, 90*time.Second, 64*1024*1024)
		if err == nil && len(raw) > 512*1024 {
			return raw, nil
		}
		if err != nil {
			lastErr = err
		} else {
			lastErr = errors.New("下载的安装包体积异常")
		}
	}
	if lastErr == nil {
		lastErr = errors.New("下载安装包失败")
	}
	return nil, lastErr
}

func handleSelfUpdateCheck(w http.ResponseWriter, r *http.Request) {
	info, err := checkSelfUpdate()
	if err != nil {
		sendJSON(w, 502, map[string]any{"success": false, "message": "检查更新失败: " + err.Error()})
		return
	}
	sendJSON(w, 200, map[string]any{
		"success":        true,
		"currentVersion": info.CurrentVersion,
		"currentBuild":   info.CurrentBuild,
		"latestVersion":  info.LatestVersion,
		"latestBuild":    info.LatestBuild,
		"hasUpdate":      info.HasUpdate,
		"arch":           info.Arch,
		"releaseTag":     info.ReleaseTag,
		"assetName":      info.AssetName,
		"assetUrl":       info.AssetURL,
		"assetSize":      info.AssetSize,
	})
}

func handleSelfUpdateApply(w http.ResponseWriter, r *http.Request) {
	cfg := loadUgosConfig()
	if cfg.Username == "" || cfg.Password == "" {
		sendJSON(w, 400, map[string]any{
			"success":    false,
			"needConfig": true,
			"message":    "请先在上方配置并保存绿联管理员账号与密码",
		})
		return
	}

	body, _ := parseJSONBody(r)
	assetURL := strings.TrimSpace(strVal(body, "assetUrl"))
	assetName := strings.TrimSpace(strVal(body, "assetName"))
	latestVer := strings.TrimSpace(strVal(body, "latestVersion"))

	if assetURL == "" || assetName == "" {
		info, err := checkSelfUpdate()
		if err != nil {
			sendJSON(w, 502, map[string]any{"success": false, "message": "获取更新包失败: " + err.Error()})
			return
		}
		assetURL = info.AssetURL
		assetName = info.AssetName
		latestVer = info.LatestVersion
	}

	upkBytes, err := downloadUpkWithMirror(assetURL)
	if err != nil {
		sendJSON(w, 502, map[string]any{"success": false, "message": "下载更新包失败: " + err.Error()})
		return
	}

	sess, err := ugosLogin(cfg)
	if err != nil {
		sendJSON(w, 400, map[string]any{"success": false, "message": err.Error()})
		return
	}

	if err := ugosUploadUpk(sess, assetName, upkBytes); err != nil {
		sendJSON(w, 500, map[string]any{"success": false, "message": err.Error()})
		return
	}

	installPath := strings.TrimSpace(cfg.InstallPath)
	if installPath == "" {
		installPath = "/volume1"
	}
	_, res, err := ugosDoJSON(sess, http.MethodPost, "/ugreen/v1/app/inst/manual", map[string]any{
		"installPath": installPath,
		"id":          "com.danborad.ugdesk",
		"as_default":  false,
		"parameters":  []any{},
		"version":     1,
	})
	if err != nil {
		sendJSON(w, 500, map[string]any{"success": false, "message": "触发覆盖更新失败: " + err.Error()})
		return
	}
	if intVal(res, "code", 0) != 200 {
		sendJSON(w, 500, map[string]any{"success": false, "message": fmt.Sprintf("应用中心更新失败: %s (code=%d)", strVal(res, "msg"), intVal(res, "code", 0))})
		return
	}

	sendJSON(w, 200, map[string]any{
		"success":       true,
		"restarting":    true,
		"latestVersion": latestVer,
		"message":       "新版本已下发安装，套件正在平滑重启中...",
	})
}
