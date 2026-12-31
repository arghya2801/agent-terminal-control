package core

import (
	"encoding/json"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"

	"golang.org/x/sys/windows"
)

// OpenCode keeps every session in one SQLite database. ATC only reads it, so its sessions
// show without its server running.

func xdg(variable, fallback string) string {
	if p := os.Getenv(variable); filepath.IsAbs(p) {
		return p
	}
	return filepath.Join(Home(), filepath.FromSlash(fallback))
}

// OpenCodeData is the folder with OpenCode's database and logs.
func OpenCodeData() string { return filepath.Join(xdg("XDG_DATA_HOME", ".local/share"), "opencode") }

func openCodeDB() string {
	if p := os.Getenv("OPENCODE_DB"); p != "" && p != ":memory:" {
		if filepath.IsAbs(p) {
			return p
		}
		return filepath.Join(OpenCodeData(), p)
	}
	return filepath.Join(OpenCodeData(), "opencode.db")
}

// OpenCodeOn reports whether the user turned OpenCode on; ATC leaves its files alone before.
func OpenCodeOn(settings Object) bool { return Bool(Obj(settings["opencode"])["enabled"]) }

// OpenCodeService is the background server as its registration file has it.
type OpenCodeService struct {
	URL      string `json:"url"`
	PID      uint32 `json:"pid"`
	Password string `json:"password"`
}

// OpenCodeRunning is the live background server, or nil.
func OpenCodeRunning() *OpenCodeService {
	file := filepath.Join(xdg("XDG_STATE_HOME", ".local/state"), "opencode", "service.json")
	st, e := os.Stat(file)
	if e != nil {
		return nil
	}
	b, e := os.ReadFile(file)
	var s OpenCodeService
	if e != nil || json.Unmarshal(b, &s) != nil || s.PID == 0 {
		return nil
	}
	h, e := windows.OpenProcess(windows.PROCESS_QUERY_LIMITED_INFORMATION|windows.SYNCHRONIZE, false, s.PID)
	if e != nil {
		return nil
	}
	defer windows.CloseHandle(h)
	// A crash leaves the file behind, and Windows gives its process id to another program,
	// which then started after the server wrote the file.
	var created, exited, kernel, user windows.Filetime
	if w, _ := windows.WaitForSingleObject(h, 0); w == windows.WAIT_OBJECT_0 || windows.GetProcessTimes(h, &created, &exited, &kernel, &user) != nil || created.Nanoseconds() > st.ModTime().UnixNano() {
		return nil
	}
	return &s
}

// OpenCodeScheduled reports whether an automation waits to run in the server, also when the
// database can't be read. Without a database, or its table, there is none.
func OpenCodeScheduled() bool {
	if _, e := os.Stat(openCodeDB()); os.IsNotExist(e) {
		return false
	}
	found := false
	e := readDB(openCodeDB(), "SELECT 1 FROM automation WHERE status = 'active' LIMIT 1", nil, func([]string) { found = true })
	return found || e != nil && !strings.Contains(e.Error(), "no such table")
}

// OpenCodeStamp changes with every write to the database, and is "" without one. SQLite
// counts its commits at the start of the -shm file.
func OpenCodeStamp() string {
	db := openCodeDB()
	st, e := os.Stat(db)
	if e != nil {
		return ""
	}
	head := make([]byte, 48)
	if f, e := os.Open(db + "-shm"); e == nil {
		_, _ = io.ReadFull(f, head)
		f.Close()
	}
	return strconv.FormatInt(st.Size(), 10) + "," + strconv.FormatInt(st.ModTime().UnixNano(), 10) + "," + string(head)
}

func msOf(s string) int64 { n, _ := strconv.ParseInt(s, 10, 64); return n }

func openCodeSessions() ([]Object, error) {
	db := openCodeDB()
	if _, e := os.Stat(db); e != nil {
		return nil, nil
	}
	live := OpenCodeRunning() != nil
	out := []Object{}
	agents := map[string]int{}
	parents := map[string]string{}
	busy := []string{}
	// A session without a title shows its first message, as OpenCode does.
	e := readDB(db, `SELECT s.id, s.parent_id, s.directory, s.time_created, s.time_updated, s.time_busy, s.time_idle, s.idle_outcome,
		s.title, CASE WHEN s.title IS NULL AND s.parent_id IS NULL THEN (SELECT json_extract(m.data, '$.text') FROM session_message m WHERE m.session_id = s.id AND m.type = 'user' ORDER BY m.seq LIMIT 1) END
		FROM session_v2 s WHERE s.time_archived IS NULL`, nil, func(c []string) {
		id, parent, began, ended := c[0], c[1], msOf(c[5]), msOf(c[6])
		working := live && began > ended
		if parent != "" {
			parents[id] = parent
			if working {
				busy = append(busy, id)
			}
			return
		}
		s := Object{"provider": "opencode", "id": id, "file": db + "#" + id, "cwd": Nullable(filepath.FromSlash(c[2])), "gitBranch": nil, "label": id[:min(len(id), 12)], "labelSource": "uuid",
			"mtimeMs": msOf(c[4]), "size": int64(0), "createdAtMs": msOf(c[3]), "activity": nil, "activitySequence": max(began, ended)}
		if t := Tidy(c[8], true); t != "" {
			s["label"], s["labelSource"] = t, "agentName"
		} else if t := Tidy(c[9], true); t != "" {
			s["label"], s["labelSource"] = t, "firstMessage"
		}
		if working {
			s["activity"] = "working"
		} else if c[7] == "interrupted" {
			s["activity"] = "interrupted"
		} else if began > 0 {
			s["activity"] = "idle"
		}
		out = append(out, s)
	})
	for _, id := range busy {
		agents[rootOf(parents, id)]++
	}
	for _, s := range out {
		if n := agents[Str(s["id"])]; n > 0 {
			s["agents"] = n
		}
	}
	return out, e
}

func rootOf(parents map[string]string, id string) string {
	for range 64 {
		p := parents[id]
		if p == "" {
			break
		}
		id = p
	}
	return id
}

var openCodeID = regexp.MustCompile(`^ses_[0-9A-Za-z]+$`)

// OpenCodeFile takes the session id out of the `file` ATC lists an OpenCode session under.
func OpenCodeFile(file string) (string, bool) {
	id, ok := strings.CutPrefix(file, openCodeDB()+"#")
	return id, ok && openCodeID.MatchString(id)
}

// OpenCodeTurns hands add each prompt, reply and tool call of a session's last n messages,
// without what a rewind took: OpenCode keeps those until the next prompt.
func OpenCodeTurns(id string, n int, add func(role, text string)) error {
	return readDB(openCodeDB(), `SELECT m.type, json_extract(m.data, '$.text'), p.type, json_extract(p.data, '$.text'), json_extract(p.data, '$.name')
		FROM (SELECT * FROM session_message o WHERE session_id = ? AND type IN ('user', 'assistant') AND NOT EXISTS (
			SELECT 1 FROM session_v2 s JOIN session_message r ON r.id = json_extract(s.revert, '$.messageID') WHERE s.id = o.session_id AND r.seq <= o.seq) ORDER BY seq DESC LIMIT `+strconv.Itoa(n)+`) m
		LEFT JOIN session_part p ON p.message_id = m.id AND m.type = 'assistant' ORDER BY m.seq, p.ordinal`, []string{id}, func(c []string) {
		switch {
		case c[0] == "user":
			add("user", c[1])
		case c[2] == "text":
			add("assistant", c[3])
		case c[2] == "tool":
			add("tool", c[4])
		}
	})
}

// OpenCodeHit is a session's newest message that holds the searched text.
type OpenCodeHit struct {
	ID, Role, Text string
	At             time.Time
}

func OpenCodeSearch(query string) []OpenCodeHit {
	db := openCodeDB()
	if _, e := os.Stat(db); e != nil {
		return nil
	}
	like := "%" + strings.NewReplacer(`\`, `\\`, `%`, `\%`, `_`, `\_`).Replace(query) + "%"
	hits := []OpenCodeHit{}
	// With max(), SQLite takes the other columns from the newest row too.
	_ = readDB(db, `SELECT h.session_id, h.role, h.text, max(h.at) FROM (
		SELECT session_id, seq, 'user' role, json_extract(data, '$.text') text, time_created at FROM session_message WHERE type = 'user'
		UNION ALL SELECT p.session_id, m.seq, 'assistant', json_extract(p.data, '$.text'), p.time_created FROM session_part p JOIN session_message m ON m.id = p.message_id WHERE p.type = 'text') h
		JOIN session_v2 s ON s.id = h.session_id
		WHERE h.text LIKE ? ESCAPE '\' AND s.parent_id IS NULL AND s.time_archived IS NULL
		AND NOT EXISTS (SELECT 1 FROM session_message r WHERE r.id = json_extract(s.revert, '$.messageID') AND r.seq <= h.seq)
		GROUP BY h.session_id ORDER BY 4 DESC`, []string{like}, func(c []string) {
		hits = append(hits, OpenCodeHit{c[0], c[1], c[2], time.UnixMilli(msOf(c[3]))})
	})
	return hits
}

// openCodeRows is OpenCode's usage with the cost it worked out itself. A subagent counts
// for the session that started it, and a fork leaves out the messages it copied.
func (c *Costs) openCodeRows() []any {
	db, key := openCodeDB(), OpenCodeStamp()
	if key == "" {
		return nil
	}
	if key == c.openCodeKey {
		return slices.Clone(c.openCode)
	}
	parents, dirs := map[string]string{}, map[string]string{}
	e := readDB(db, "SELECT id, parent_id, directory FROM session_v2", nil, func(r []string) { parents[r[0]], dirs[r[0]] = r[1], filepath.FromSlash(r[2]) })
	cwds := map[string]string{}
	rows := map[string]Object{}
	if e == nil {
		e = readDB(db, `SELECT m.session_id, strftime('%Y-%m-%dT%H', m.time_created / 1000, 'unixepoch') hour, coalesce(json_extract(m.data, '$.model.providerID') || '/' || json_extract(m.data, '$.model.id'), json_extract(s.model, '$.providerID') || '/' || json_extract(s.model, '$.id')) model,
			sum(json_extract(m.data, '$.tokens.input')), sum(json_extract(m.data, '$.tokens.output')), sum(json_extract(m.data, '$.tokens.reasoning')),
			sum(json_extract(m.data, '$.tokens.cache.read')), sum(json_extract(m.data, '$.tokens.cache.write')), sum(json_extract(m.data, '$.cost'))
			FROM session_message m JOIN session_v2 s ON s.id = m.session_id
			WHERE m.type IN ('assistant', 'compaction') AND m.time_created >= s.time_created AND json_extract(m.data, '$.tokens') IS NOT NULL GROUP BY 1, 2, 3`, nil, func(r []string) {
			id := rootOf(parents, r[0])
			model := r[2]
			if model == "" {
				model = "unknown"
			}
			k := r[1] + "\x00" + id + "\x00" + model
			row := rows[k]
			if row == nil {
				row = newRow("opencode", r[1], id, dirs[id], model, cwds)
				rows[k] = row
			}
			input, output, reasoning, read, write := msOf(r[3]), msOf(r[4]), msOf(r[5]), msOf(r[6]), msOf(r[7])
			addNumber(row, "input", input)
			addNumber(row, "output", output+reasoning)
			addNumber(row, "reasoning", reasoning)
			addNumber(row, "cacheRead", read)
			addNumber(row, "cacheWrite", write)
			addNumber(row, "totalTokens", input+output+reasoning+read+write)
			cost, _ := strconv.ParseFloat(r[8], 64)
			row["costUsd"] = Num(row["costUsd"]) + cost
		})
	}
	if e != nil {
		return slices.Clone(c.openCode)
	}
	c.openCodeKey, c.openCode = key, sortedRows(rows)
	return slices.Clone(c.openCode)
}
