package main

import (
	"bytes"
	"compress/gzip"
	_ "embed"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"sort"
	"strings"
	"sync"
	"time"
)

//go:embed iconstation.json.gz
var iconstationGz []byte

type iconStationEntry struct {
	Name   string `json:"n"`
	URL    string `json:"u"`
	Source string `json:"s"`
	norm   string
}

var (
	iconStationOnce  sync.Once
	iconStationItems []iconStationEntry
	iconStationMu    sync.RWMutex
	iconThumbCache   = make(map[string]cachedThumb)
)

type cachedThumb struct {
	mime string
	data []byte
	at   time.Time
}

func normalizeIconKey(s string) string {
	s = strings.ToLower(strings.TrimSpace(s))
	replacer := strings.NewReplacer("-", "", "_", "", " ", "", ".", "")
	return replacer.Replace(s)
}

func sourcePriority(src string) int {
	switch src {
	case "hd":
		return 50
	case "homarr":
		return 45
	case "open":
		return 35
	case "mac":
		return 25
	case "thiings":
		return 15
	default:
		return 10
	}
}

func initIconstation() {
	iconStationOnce.Do(func() {
		gr, err := gzip.NewReader(bytes.NewReader(iconstationGz))
		if err != nil {
			return
		}
		defer gr.Close()
		raw, err := io.ReadAll(gr)
		if err != nil {
			return
		}
		var list []iconStationEntry
		if err := json.Unmarshal(raw, &list); err != nil {
			return
		}
		for i := range list {
			list[i].norm = normalizeIconKey(list[i].Name)
		}
		iconStationItems = list
	})
}

var featuredIconKeywords = []string{
	"jellyfin", "emby", "plex", "moviepilot", "qbittorrent", "transmission",
	"alist", "openlist", "clouddrive", "lucky", "1panel", "portainer",
	"docker", "home-assistant", "immich", "navidrome", "komga", "syncthing",
	"vaultwarden", "adguard", "gitea", "nextcloud", "qinglong", "xunlei",
	"nastool", "sonarr", "radarr", "prowlarr", "jackett", "bazarr",
	"aria2", "synology", "ugreen", "nginx", "grafana", "uptime-kuma",
}

func searchIconstation(query, sourceFilter string, limit int) []map[string]string {
	initIconstation()
	if limit <= 0 {
		limit = 36
	}
	q := strings.TrimSpace(query)
	sourceFilter = strings.TrimSpace(strings.ToLower(sourceFilter))

	type scored struct {
		item  iconStationEntry
		score int
	}

	if q == "" {
		// 默认展示热门 NAS 应用精选图标
		var res []map[string]string
		seen := make(map[string]bool)
		for _, kw := range featuredIconKeywords {
			nkw := normalizeIconKey(kw)
			bestIdx := -1
			bestScore := -1
			for i, it := range iconStationItems {
				if sourceFilter != "" && it.Source != sourceFilter {
					continue
				}
				sc := 0
				if it.norm == nkw || it.norm == nkw+"1" {
					sc = 200 + sourcePriority(it.Source)
				} else if strings.HasPrefix(it.norm, nkw) {
					sc = 120 + sourcePriority(it.Source) - len(it.norm)
				}
				if sc > bestScore {
					bestScore = sc
					bestIdx = i
				}
			}
			if bestIdx >= 0 {
				it := iconStationItems[bestIdx]
				if !seen[it.URL] {
					seen[it.URL] = true
					res = append(res, map[string]string{
						"name":   it.Name,
						"url":    it.URL,
						"source": it.Source,
					})
					if len(res) >= limit {
						break
					}
				}
			}
		}
		return res
	}

	tokens := strings.Fields(strings.ToLower(q))
	qNorm := normalizeIconKey(q)
	var matches []scored

	for _, it := range iconStationItems {
		if sourceFilter != "" && it.Source != sourceFilter {
			continue
		}
		lowerName := strings.ToLower(it.Name)
		allMatch := true
		for _, tk := range tokens {
			if !strings.Contains(lowerName, tk) && !strings.Contains(it.norm, normalizeIconKey(tk)) {
				allMatch = false
				break
			}
		}
		if !allMatch {
			continue
		}
		sc := sourcePriority(it.Source)
		if it.norm == qNorm {
			sc += 500
		} else if it.norm == qNorm+"1" || it.norm == qNorm+"01" {
			sc += 420
		} else if strings.HasPrefix(it.norm, qNorm) {
			sc += 300 - minInt(len(it.norm)-len(qNorm), 80)
		} else if strings.Contains(it.norm, qNorm) {
			sc += 180 - minInt(len(it.norm)-len(qNorm), 80)
		} else {
			sc += 80
		}
		matches = append(matches, scored{item: it, score: sc})
	}

	sort.Slice(matches, func(i, j int) bool {
		if matches[i].score != matches[j].score {
			return matches[i].score > matches[j].score
		}
		return len(matches[i].item.Name) < len(matches[j].item.Name)
	})

	if len(matches) > limit {
		matches = matches[:limit]
	}
	res := make([]map[string]string, 0, len(matches))
	for _, m := range matches {
		res = append(res, map[string]string{
			"name":   m.item.Name,
			"url":    m.item.URL,
			"source": m.item.Source,
		})
	}
	return res
}

func minInt(a, b int) int {
	if a < b {
		return a
	}
	return b
}

func buildMirrorCandidates(rawURL string) []string {
	candidates := []string{rawURL}
	const rawPrefix = "https://raw.githubusercontent.com/"
	if strings.HasPrefix(rawURL, rawPrefix) {
		rest := strings.TrimPrefix(rawURL, rawPrefix)
		parts := strings.SplitN(rest, "/", 4) // user / repo / branch / path
		if len(parts) == 4 {
			cdn := fmt.Sprintf("https://cdn.jsdelivr.net/gh/%s/%s@%s/%s", parts[0], parts[1], parts[2], parts[3])
			candidates = append(candidates, cdn)
		}
		candidates = append(candidates,
			"https://ghfast.top/"+rawURL,
			"https://mirror.ghproxy.com/"+rawURL,
		)
	}
	return candidates
}

func fetchImageWithMirror(rawURL string) (string, []byte, error) {
	var lastErr error
	for _, u := range buildMirrorCandidates(rawURL) {
		ct, buf, err := httpGetBytes(u)
		if err == nil {
			if mime := isValidImageBuffer(buf, ct); mime != "" {
				return mime, buf, nil
			}
			lastErr = fmt.Errorf("非有效图片 (%s)", u)
		} else {
			lastErr = err
		}
	}
	if lastErr == nil {
		lastErr = fmt.Errorf("下载图标失败")
	}
	return "", nil, lastErr
}

func handleIconstationSearch(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query().Get("q")
	src := r.URL.Query().Get("source")
	list := searchIconstation(q, src, 36)
	initIconstation()
	sendJSON(w, 200, map[string]any{
		"success": true,
		"total":   len(iconStationItems),
		"icons":   list,
	})
}

func handleIconstationImg(w http.ResponseWriter, r *http.Request) {
	rawURL := strings.TrimSpace(r.URL.Query().Get("u"))
	if rawURL == "" {
		http.Error(w, "missing u", http.StatusBadRequest)
		return
	}
	uParsed, err := url.Parse(rawURL)
	if err != nil || (uParsed.Scheme != "http" && uParsed.Scheme != "https") {
		http.Error(w, "invalid url", http.StatusBadRequest)
		return
	}

	iconStationMu.RLock()
	cached, ok := iconThumbCache[rawURL]
	iconStationMu.RUnlock()
	if ok && time.Since(cached.at) < 30*time.Minute {
		w.Header().Set("Content-Type", cached.mime)
		w.Header().Set("Cache-Control", "public, max-age=86400")
		_, _ = w.Write(cached.data)
		return
	}

	mime, buf, err := fetchImageWithMirror(rawURL)
	if err != nil {
		http.Error(w, "fetch failed", http.StatusBadGateway)
		return
	}

	iconStationMu.Lock()
	if len(iconThumbCache) > 300 {
		iconThumbCache = make(map[string]cachedThumb)
	}
	iconThumbCache[rawURL] = cachedThumb{mime: mime, data: buf, at: time.Now()}
	iconStationMu.Unlock()

	w.Header().Set("Content-Type", mime)
	w.Header().Set("Cache-Control", "public, max-age=86400")
	_, _ = w.Write(buf)
}
