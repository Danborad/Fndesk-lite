package main

import (
	"context"
	"crypto/tls"
	"encoding/json"
	"fmt"
	"html"
	"net/http"
	"net/http/httputil"
	"net/url"
	"os"
	"os/signal"
	"path/filepath"
	"regexp"
	"strings"
	"syscall"
	"time"
)

type stubTarget struct {
	Title       string `json:"title"`
	Target      string `json:"target"`
	InitialPath string `json:"initialPath"`
}

func loadTarget() stubTarget {
	exe, _ := os.Executable()
	baseDir := filepath.Dir(filepath.Dir(exe))
	installDir := strings.TrimSpace(os.Getenv("UGAPP_INSTALL_DIR"))
	if installDir == "" {
		installDir = baseDir
	}
	var cfg stubTarget
	for _, p := range []string{
		filepath.Join(installDir, "target.json"),
		filepath.Join(baseDir, "target.json"),
	} {
		if b, err := os.ReadFile(p); err == nil {
			if json.Unmarshal(b, &cfg) == nil && strings.TrimSpace(cfg.Target) != "" {
				return cfg
			}
		}
	}
	return cfg
}

func main() {
	port := strings.TrimSpace(os.Getenv("PORT"))
	if port == "" {
		port = "12002"
	}

	cfg := loadTarget()
	targetURL, err := url.Parse(strings.TrimSpace(cfg.Target))

	var handler http.Handler
	if err != nil || targetURL == nil || targetURL.Host == "" {
		handler = http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "text/html; charset=utf-8")
			w.WriteHeader(http.StatusBadGateway)
			_, _ = fmt.Fprintf(w, "<h3>%s</h3><p>未配置有效的代理目标地址 (%s)</p>", html.EscapeString(cfg.Title), html.EscapeString(cfg.Target))
		})
	} else {
		proxy := httputil.NewSingleHostReverseProxy(targetURL)
		proxy.Transport = &http.Transport{
			TLSClientConfig:     &tls.Config{InsecureSkipVerify: true},
			Proxy:               http.ProxyFromEnvironment,
			MaxIdleConns:        64,
			IdleConnTimeout:     90 * time.Second,
			TLSHandshakeTimeout: 10 * time.Second,
		}
		origDirector := proxy.Director
		targetOrigin := targetURL.Scheme + "://" + targetURL.Host
		proxy.Director = func(req *http.Request) {
			origDirector(req)
			req.Host = targetURL.Host
			if req.Header.Get("Origin") != "" {
				req.Header.Set("Origin", targetOrigin)
			}
			if ref := req.Header.Get("Referer"); ref != "" {
				if ru, err := url.Parse(ref); err == nil {
					req.Header.Set("Referer", targetOrigin+ru.RequestURI())
				}
			}
		}
		reSameSiteStrict := regexp.MustCompile(`(?i)SameSite=Strict`)
		proxy.ModifyResponse = func(resp *http.Response) error {
			resp.Header.Del("X-Frame-Options")
			resp.Header.Del("Content-Security-Policy")
			if cookies := resp.Header.Values("Set-Cookie"); len(cookies) > 0 {
				resp.Header.Del("Set-Cookie")
				for _, c := range cookies {
					resp.Header.Add("Set-Cookie", reSameSiteStrict.ReplaceAllString(c, "SameSite=Lax"))
				}
			}
			if loc := resp.Header.Get("Location"); loc != "" {
				if strings.HasPrefix(loc, targetOrigin+"/") {
					resp.Header.Set("Location", strings.TrimPrefix(loc, targetOrigin))
				} else if loc == targetOrigin {
					resp.Header.Set("Location", "/")
				}
			}
			return nil
		}
		proxy.ErrorHandler = func(w http.ResponseWriter, r *http.Request, e error) {
			w.Header().Set("Content-Type", "text/html; charset=utf-8")
			w.WriteHeader(http.StatusBadGateway)
			_, _ = fmt.Fprintf(w, `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>%s</title><style>body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;font-family:-apple-system,sans-serif;background:#f5f6f8;color:#1d2129}.card{background:#fff;padding:24px 28px;border-radius:14px;box-shadow:0 8px 28px rgba(0,0,0,.08);text-align:center;max-width:340px}.btn{display:inline-block;margin-top:14px;padding:8px 18px;border-radius:8px;background:#165dff;color:#fff;text-decoration:none;font-size:13px}</style></head><body><div class="card"><h3 style="margin:0 0 8px">%s 暂不可达</h3><p style="margin:0;font-size:13px;color:#4e5969">目标服务（%s）未启动或连接超时，请确认服务已运行。</p><a class="btn" href="javascript:location.reload()">重试</a></div></body></html>`,
				html.EscapeString(cfg.Title), html.EscapeString(cfg.Title), html.EscapeString(targetOrigin))
		}

		initPath := strings.TrimSpace(cfg.InitialPath)
		if initPath != "" && !strings.HasPrefix(initPath, "/") {
			initPath = "/" + initPath
		}
		handler = http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if initPath != "" && initPath != "/" && r.URL.Path == "/" {
				http.Redirect(w, r, initPath, http.StatusFound)
				return
			}
			proxy.ServeHTTP(w, r)
		})
	}

	srv := &http.Server{
		Addr:    "127.0.0.1:" + port,
		Handler: handler,
	}
	go func() {
		_ = srv.ListenAndServe()
	}()

	ch := make(chan os.Signal, 1)
	signal.Notify(ch, syscall.SIGTERM, syscall.SIGINT)
	<-ch
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	_ = srv.Shutdown(ctx)
}
