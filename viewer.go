package main

import (
	"encoding/base64"
	"fmt"
	"io"
	"net/url"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"strings"
	"unicode/utf8"
)

const maxViewFile = 20 << 20

// FileView is a file as the viewer beside the chat shows it (#331, #336).
type FileView struct {
	// html, csv, or image, whose text is a data URL.
	Kind string `json:"kind"`
	Text string `json:"text"`
	// When the file last changed. Equal to the caller's: nothing new, and no text.
	Modified int64 `json:"modified"`
}

var imageTypes = map[string]string{
	".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp",
	".avif": "image/avif", ".bmp": "image/bmp", ".ico": "image/x-icon", ".svg": "image/svg+xml",
}

// What a page may take from its own folder.
var assetTypes = map[string]string{
	".css": "text/css", ".js": "text/javascript", ".mjs": "text/javascript",
	".woff": "font/woff", ".woff2": "font/woff2", ".ttf": "font/ttf", ".mp4": "video/mp4", ".webm": "video/webm", ".mp3": "audio/mpeg",
}

func (a *App) ViewFile(name string, have int64) (FileView, error) {
	view := FileView{}
	if !filepath.IsAbs(name) || strings.HasPrefix(name, `\\`) {
		return view, fmt.Errorf("not a local absolute path: %s", name)
	}
	st, e := os.Stat(name)
	if os.IsNotExist(e) {
		return view, fmt.Errorf("no such file: %s", name)
	} else if e != nil {
		return view, e
	}
	if !st.Mode().IsRegular() {
		return view, fmt.Errorf("not a file: %s", name)
	}
	if st.Size() > maxViewFile {
		return view, fmt.Errorf("file is over 20 MB: %s", name)
	}
	ext := strings.ToLower(filepath.Ext(name))
	image := imageTypes[ext]
	switch {
	case image != "":
		view.Kind = "image"
	case ext == ".html" || ext == ".htm":
		view.Kind = "html"
	case ext == ".csv" || ext == ".tsv":
		view.Kind = "csv"
	default:
		return view, fmt.Errorf("no viewer for %s files", ext)
	}
	if view.Modified = st.ModTime().UnixMilli(); view.Modified == have {
		return view, nil
	}
	b, e := os.ReadFile(name)
	if e != nil {
		return view, e
	}
	switch view.Kind {
	case "image":
		view.Text = dataURL(image, b)
	case "csv":
		view.Text = decodeText(b)
	case "html":
		root, e := os.OpenRoot(filepath.Dir(name))
		if e != nil {
			return view, e
		}
		defer root.Close()
		left := int64(maxViewFile)
		view.Text = inlineAssets(root, decodeText(b), &left)
	}
	return view, nil
}

func dataURL(mime string, b []byte) string {
	return "data:" + mime + ";base64," + base64.StdEncoding.EncodeToString(b)
}

// decodeText reads UTF-8, else Latin-1, which is close to what Excel saves a CSV in.
func decodeText(b []byte) string {
	if utf8.Valid(b) {
		return strings.TrimPrefix(string(b), "\ufeff")
	}
	r := make([]rune, len(b))
	for i, c := range b {
		r[i] = rune(c)
	}
	return string(r)
}

var (
	assetTag  = regexp.MustCompile(`(?i)<(?:link|script|img|source|video|audio|image|input)\b[^>]*>`)
	assetAttr = regexp.MustCompile(`(?i)(\s(?:src|href|poster)\s*=\s*)("[^"]*"|'[^']*')`)
	cssURL    = regexp.MustCompile(`(?i)url\(\s*["']?([^"')]+?)["']?\s*\)`)
)

// inlineAssets puts the styles, scripts, images and fonts a page takes from its own folder into
// it as data URLs. The page runs sandboxed with no address of its own, so it could not load them.
// The root keeps it from reading anything outside that folder.
func inlineAssets(root *os.Root, html string, left *int64) string {
	html = assetTag.ReplaceAllStringFunc(html, func(tag string) string {
		return assetAttr.ReplaceAllStringFunc(tag, func(attr string) string {
			m := assetAttr.FindStringSubmatch(attr)
			if data := asset(root, ".", strings.Trim(m[2], `"'`), left); data != "" {
				return m[1] + `"` + data + `"`
			}
			return attr
		})
	})
	return inlineCSS(root, ".", html, left)
}

func inlineCSS(root *os.Root, dir, css string, left *int64) string {
	return cssURL.ReplaceAllStringFunc(css, func(ref string) string {
		if data := asset(root, dir, cssURL.FindStringSubmatch(ref)[1], left); data != "" {
			return "url(" + data + ")"
		}
		return ref
	})
}

// asset is the data URL of a file a page in dir refers to, or "" when it is not one to inline.
func asset(root *os.Root, dir, ref string, left *int64) string {
	u, e := url.Parse(ref)
	if e != nil || u.Scheme != "" || u.Host != "" || u.Path == "" {
		return ""
	}
	// A built site's /assets/x.css is meant from its own root.
	name := strings.TrimPrefix(u.Path, "/")
	if name == u.Path {
		name = path.Join(dir, name)
	}
	ext := strings.ToLower(path.Ext(name))
	mime := imageTypes[ext] + assetTypes[ext]
	if mime == "" {
		return ""
	}
	f, e := root.Open(filepath.FromSlash(name))
	if e != nil {
		return ""
	}
	defer f.Close()
	if st, e := f.Stat(); e != nil || !st.Mode().IsRegular() || st.Size() > *left {
		return ""
	}
	b, e := io.ReadAll(io.LimitReader(f, *left))
	if e != nil {
		return ""
	}
	*left -= int64(len(b))
	if ext == ".css" {
		b = []byte(inlineCSS(root, path.Dir(name), string(b), left))
	}
	return dataURL(mime, b)
}
