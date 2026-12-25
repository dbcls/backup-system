package config_test

import (
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"

	"pgregory.net/rapid"

	"github.com/dbcls/backup-system/cli/internal/config"
)

const fullConfig = `{
  "service": { "id": "0b0e6f6c-6c1e-4d0b-9a57-0c9b3d6c2f11", "label": "My Service" },
  "server": { "url": "https://zuke.example.org", "token": "secret" },
  "before": [
    { "command": ["/path/to/dump-db.sh"], "timeout": "1h" }
  ],
  "policies": [
    {
      "name": "daily",
      "every": "1d",
      "keep_snapshots": 30,
      "sources": [
        { "name": "dump", "path": "/path/to/dump" },
        { "name": "uploads", "path": "/path/to/uploads", "exclude": ["tmp/"] }
      ],
      "destination": {
        "name": "object-storage",
        "type": "s3",
        "endpoint": "https://s3.example.org",
        "bucket": "backup",
        "prefix": "0b0e6f6c-6c1e-4d0b-9a57-0c9b3d6c2f11",
        "credentials_file": "/path/to/zuke/object-storage.credentials"
      }
    },
    {
      "name": "every-3-days",
      "every": "3d",
      "keep_snapshots": 30,
      "sources": [
        { "name": "runs", "path": "/path/to/runs" }
      ],
      "before": [
        { "command": ["/bin/sh", "-c", "sync"], "cwd": "/path/to", "env": { "A": "1" }, "timeout": "5m" }
      ],
      "destination": {
        "name": "other-site",
        "type": "remote",
        "host": "backup-host",
        "path": "/path/to/place/0b0e6f6c"
      },
      "max_removed": "10%",
      "lock_file": "/var/lock/zuke-every-3-days.lock"
    }
  ]
}`

func TestParse_FullConfig_ReturnsAllValues(t *testing.T) {
	t.Parallel()
	cfg, err := config.Parse([]byte(fullConfig), "/etc/zuke")
	if err != nil {
		t.Fatalf("Parse returned an error: %v", err)
	}
	if cfg.Service != (config.Service{ID: "0b0e6f6c-6c1e-4d0b-9a57-0c9b3d6c2f11", Label: "My Service"}) {
		t.Errorf("Service = %+v", cfg.Service)
	}
	if cfg.Server != (config.Server{URL: "https://zuke.example.org", Token: "secret"}) {
		t.Errorf("Server = %+v", cfg.Server)
	}
	wantBefore := []config.Command{{Command: []string{"/path/to/dump-db.sh"}, Timeout: time.Hour}}
	if !reflect.DeepEqual(cfg.Before, wantBefore) {
		t.Errorf("Before = %+v, want %+v", cfg.Before, wantBefore)
	}
	if len(cfg.Policies) != 2 {
		t.Fatalf("len(Policies) = %d, want 2", len(cfg.Policies))
	}

	daily := cfg.Policies[0]
	if daily.Name != "daily" || daily.Every != 24*time.Hour || daily.KeepSnapshots != 30 {
		t.Errorf("daily = %+v", daily)
	}
	if daily.MaxRemoved != 50 {
		t.Errorf("daily.MaxRemoved = %d, want the default 50", daily.MaxRemoved)
	}
	if daily.LockFile != "/etc/zuke/daily.lock" {
		t.Errorf("daily.LockFile = %q, want the default in the directory of the configuration file", daily.LockFile)
	}
	if len(daily.Sources) != 2 || daily.Sources[1].Name != "uploads" || daily.Sources[1].Path != "/path/to/uploads" {
		t.Fatalf("daily.Sources = %+v", daily.Sources)
	}
	if !reflect.DeepEqual(daily.Sources[1].Exclude, []string{"tmp/"}) {
		t.Errorf("daily.Sources[1].Exclude = %q", daily.Sources[1].Exclude)
	}
	if !daily.Sources[1].Matcher.Match("tmp", true) || daily.Sources[1].Matcher.Match("a/tmp", true) {
		t.Errorf("daily.Sources[1].Matcher does not follow the pattern tmp/")
	}
	if daily.Sources[0].Matcher.Match("tmp", true) {
		t.Errorf("daily.Sources[0].Matcher excludes a path, but the source has no pattern")
	}
	wantDest := config.Destination{
		Name: "object-storage", Type: config.TypeS3, Endpoint: "https://s3.example.org", Bucket: "backup",
		Prefix: "0b0e6f6c-6c1e-4d0b-9a57-0c9b3d6c2f11", CredentialsFile: "/path/to/zuke/object-storage.credentials",
	}
	if daily.Destination != wantDest {
		t.Errorf("daily.Destination = %+v, want %+v", daily.Destination, wantDest)
	}

	other := cfg.Policies[1]
	if other.Every != 72*time.Hour || other.MaxRemoved != 10 || other.LockFile != "/var/lock/zuke-every-3-days.lock" {
		t.Errorf("every-3-days = %+v", other)
	}
	wantCmd := config.Command{
		Command: []string{"/bin/sh", "-c", "sync"}, Cwd: "/path/to", Env: map[string]string{"A": "1"}, Timeout: 5 * time.Minute,
	}
	if len(other.Before) != 1 || !reflect.DeepEqual(other.Before[0], wantCmd) {
		t.Errorf("every-3-days.Before = %+v, want %+v", other.Before, wantCmd)
	}
	if other.Destination.Type != config.TypeRemote || other.Destination.Host != "backup-host" {
		t.Errorf("every-3-days.Destination = %+v", other.Destination)
	}

	if p, ok := cfg.Policy("every-3-days"); !ok || p.Name != "every-3-days" {
		t.Errorf("Policy(every-3-days) = %+v, %v", p, ok)
	}
	if _, ok := cfg.Policy("weekly"); ok {
		t.Errorf("Policy(weekly) found a policy")
	}
}

func TestParse_FirstConfig_HasNoPolicies(t *testing.T) {
	t.Parallel()
	cfg, err := config.Parse([]byte(`{
		"service": { "id": "id-1", "label": "label" },
		"server": { "url": "https://zuke.example.org", "token": "t" }
	}`), "/etc/zuke")
	if err != nil {
		t.Fatalf("Parse returned an error: %v", err)
	}
	if len(cfg.Policies) != 0 || len(cfg.Before) != 0 {
		t.Fatalf("cfg = %+v, want no policies and no commands", cfg)
	}
}

func TestParse_NoServer_DoesNotSendResults(t *testing.T) {
	t.Parallel()
	for _, server := range []string{``, `"server": {},`, `"server": {"url": ""},`} {
		cfg, err := config.Parse([]byte(`{`+server+`"service": {"id": "i", "label": "l"}}`), "/")
		if err != nil {
			t.Fatalf("Parse with %q returned an error: %v", server, err)
		}
		if cfg.Server.URL != "" {
			t.Fatalf("Server.URL = %q, want empty", cfg.Server.URL)
		}
	}
}

// base returns a valid configuration as a tree that a test can change.
func base(t *testing.T) map[string]any {
	t.Helper()
	var m map[string]any
	if err := json.Unmarshal([]byte(fullConfig), &m); err != nil {
		t.Fatalf("the test configuration is not valid JSON: %v", err)
	}

	return m
}

func policy(m map[string]any, i int) map[string]any {
	return m["policies"].([]any)[i].(map[string]any)
}

func source(m map[string]any, p, s int) map[string]any {
	return policy(m, p)["sources"].([]any)[s].(map[string]any)
}

func dest(m map[string]any, p int) map[string]any {
	return policy(m, p)["destination"].(map[string]any)
}

func parseTree(t *testing.T, m map[string]any) (*config.Config, error) {
	t.Helper()
	data, err := json.Marshal(m)
	if err != nil {
		t.Fatalf("marshal the test configuration: %v", err)
	}

	return config.Parse(data, "/etc/zuke")
}

func TestParse_InvalidValue_ErrorNamesTheField(t *testing.T) {
	t.Parallel()
	tests := []struct {
		label   string
		change  func(m map[string]any)
		wantErr string
	}{
		{"no service", func(m map[string]any) { delete(m, "service") }, "service: required"},
		{"no service id", func(m map[string]any) { m["service"].(map[string]any)["id"] = "" }, "service.id: required"},
		{"no service label", func(m map[string]any) { delete(m["service"].(map[string]any), "label") }, "service.label: required"},
		{"unknown top field", func(m map[string]any) { m["polices"] = []any{} }, `unknown field "polices"`},
		{"unknown service field", func(m map[string]any) { m["service"].(map[string]any)["name"] = "x" }, `unknown field "name"`},
		{"unknown policy field", func(m map[string]any) { policy(m, 0)["keep"] = "30d" }, `unknown field "keep"`},
		{"unknown source field", func(m map[string]any) { source(m, 0, 0)["excludes"] = []any{} }, `unknown field "excludes"`},
		{"unknown destination field", func(m map[string]any) { dest(m, 0)["url"] = "x" }, `unknown field "url"`},
		{"unknown command field", func(m map[string]any) { m["before"].([]any)[0].(map[string]any)["shell"] = true }, `unknown field "shell"`},
		{"server url without token", func(m map[string]any) { delete(m["server"].(map[string]any), "token") }, "server.token: required"},
		{"server url without scheme", func(m map[string]any) { m["server"].(map[string]any)["url"] = "zuke.example.org" }, "server.url:"},
		{"server url with other scheme", func(m map[string]any) { m["server"].(map[string]any)["url"] = "ftp://zuke.example.org" }, "server.url:"},
		{"command empty", func(m map[string]any) { m["before"].([]any)[0].(map[string]any)["command"] = []any{} }, "before[0].command: required"},
		{"command program empty", func(m map[string]any) { m["before"].([]any)[0].(map[string]any)["command"] = []any{""} }, "before[0].command: required"},
		{"command timeout zero", func(m map[string]any) { m["before"].([]any)[0].(map[string]any)["timeout"] = "0s" }, "before[0].timeout:"},
		{"command timeout invalid", func(m map[string]any) { m["before"].([]any)[0].(map[string]any)["timeout"] = "1 hour" }, "before[0].timeout:"},
		{"command cwd relative", func(m map[string]any) { m["before"].([]any)[0].(map[string]any)["cwd"] = "scripts" }, "before[0].cwd:"},
		{"policy command timeout invalid", func(m map[string]any) {
			policy(m, 1)["before"].([]any)[0].(map[string]any)["timeout"] = "5"
		}, "policies[1].before[0].timeout:"},
		{"no policy name", func(m map[string]any) { delete(policy(m, 0), "name") }, "policies[0].name: required"},
		{"policy name with slash", func(m map[string]any) { policy(m, 0)["name"] = "a/b" }, "policies[0].name:"},
		{"policy name with space", func(m map[string]any) { policy(m, 0)["name"] = "every day" }, "policies[0].name:"},
		{"policy name japanese", func(m map[string]any) { policy(m, 0)["name"] = "毎日" }, "policies[0].name:"},
		{"policy name dot", func(m map[string]any) { policy(m, 0)["name"] = "." }, "policies[0].name:"},
		{"policy name dot dot", func(m map[string]any) { policy(m, 0)["name"] = ".." }, "policies[0].name:"},
		{"policy name with newline", func(m map[string]any) { policy(m, 0)["name"] = "daily\n" }, "policies[0].name:"},
		{"same policy name", func(m map[string]any) { policy(m, 1)["name"] = "daily" }, `policies[1].name: "daily" is also the name of policies[0]`},
		{"no every", func(m map[string]any) { delete(policy(m, 0), "every") }, "policies[0].every: required"},
		{"every zero", func(m map[string]any) { policy(m, 0)["every"] = "0d" }, "policies[0].every:"},
		{"every invalid", func(m map[string]any) { policy(m, 0)["every"] = "daily" }, "policies[0].every:"},
		{"every number", func(m map[string]any) { policy(m, 0)["every"] = 1 }, "every"},
		{"no keep_snapshots", func(m map[string]any) { delete(policy(m, 0), "keep_snapshots") }, "policies[0].keep_snapshots:"},
		{"keep_snapshots zero", func(m map[string]any) { policy(m, 0)["keep_snapshots"] = 0 }, "policies[0].keep_snapshots:"},
		{"keep_snapshots negative", func(m map[string]any) { policy(m, 0)["keep_snapshots"] = -1 }, "policies[0].keep_snapshots:"},
		{"keep_snapshots fraction", func(m map[string]any) { policy(m, 0)["keep_snapshots"] = 1.5 }, "keep_snapshots"},
		{"no sources", func(m map[string]any) { delete(policy(m, 0), "sources") }, "policies[0].sources: required"},
		{"empty sources", func(m map[string]any) { policy(m, 0)["sources"] = []any{} }, "policies[0].sources: required"},
		{"no source name", func(m map[string]any) { delete(source(m, 0, 1), "name") }, "policies[0].sources[1].name: required"},
		{"source name with slash", func(m map[string]any) { source(m, 0, 1)["name"] = "a/b" }, "policies[0].sources[1].name:"},
		{"source name with percent", func(m map[string]any) { source(m, 0, 1)["name"] = "100%" }, "policies[0].sources[1].name:"},
		{"same source name", func(m map[string]any) { source(m, 0, 1)["name"] = "dump" }, `policies[0].sources[1].name: "dump" is also the name of policies[0].sources[0]`},
		{"no source path", func(m map[string]any) { delete(source(m, 0, 0), "path") }, "policies[0].sources[0].path: required"},
		{"relative source path", func(m map[string]any) { source(m, 0, 0)["path"] = "data/dump" }, "policies[0].sources[0].path:"},
		{"exclude absolute", func(m map[string]any) { source(m, 0, 1)["exclude"] = []any{"tmp/", "/path/to/uploads/tmp"} }, "policies[0].sources[1].exclude[1]"},
		{"exclude negation", func(m map[string]any) { source(m, 0, 1)["exclude"] = []any{"!keep"} }, "policies[0].sources[1].exclude[0]"},
		{"exclude empty", func(m map[string]any) { source(m, 0, 1)["exclude"] = []any{""} }, "policies[0].sources[1].exclude[0]"},
		{"no destination", func(m map[string]any) { delete(policy(m, 0), "destination") }, "policies[0].destination: required"},
		{"no destination name", func(m map[string]any) { delete(dest(m, 0), "name") }, "policies[0].destination.name: required"},
		{"destination name with slash", func(m map[string]any) { dest(m, 0)["name"] = "a/b" }, "policies[0].destination.name:"},
		{"destination name with space", func(m map[string]any) { dest(m, 0)["name"] = "object storage" }, "policies[0].destination.name:"},
		{"destination name of two dots", func(m map[string]any) { dest(m, 0)["name"] = ".." }, "policies[0].destination.name:"},
		{"no destination type", func(m map[string]any) { delete(dest(m, 0), "type") }, "policies[0].destination.type: required"},
		{"unknown destination type", func(m map[string]any) { dest(m, 0)["type"] = "ssh" }, "policies[0].destination.type:"},
		{"s3 without endpoint", func(m map[string]any) { delete(dest(m, 0), "endpoint") }, "policies[0].destination.endpoint: required"},
		{"s3 without bucket", func(m map[string]any) { delete(dest(m, 0), "bucket") }, "policies[0].destination.bucket: required"},
		{"s3 endpoint without scheme", func(m map[string]any) { dest(m, 0)["endpoint"] = "s3.example.org" }, "policies[0].destination.endpoint:"},
		{"s3 relative credentials_file", func(m map[string]any) { dest(m, 0)["credentials_file"] = "s3.credentials" }, "policies[0].destination.credentials_file:"},
		{"s3 with host", func(m map[string]any) { dest(m, 0)["host"] = "h" }, "policies[0].destination.host: cannot have a value"},
		{"s3 with path", func(m map[string]any) { dest(m, 0)["path"] = "/p" }, "policies[0].destination.path: cannot have a value"},
		{"remote without host", func(m map[string]any) { delete(dest(m, 1), "host") }, "policies[1].destination.host: required"},
		{"remote without path", func(m map[string]any) { delete(dest(m, 1), "path") }, "policies[1].destination.path: required"},
		{"remote with bucket", func(m map[string]any) { dest(m, 1)["bucket"] = "b" }, "policies[1].destination.bucket: cannot have a value"},
		{"remote with region", func(m map[string]any) { dest(m, 1)["region"] = "r" }, "policies[1].destination.region: cannot have a value"},
		{"local without path", func(m map[string]any) {
			policy(m, 1)["destination"] = map[string]any{"name": "n", "type": "local"}
		}, "policies[1].destination.path: required"},
		{"local relative path", func(m map[string]any) {
			policy(m, 1)["destination"] = map[string]any{"name": "n", "type": "local", "path": "mnt/backup"}
		}, "policies[1].destination.path:"},
		{"local with host", func(m map[string]any) {
			policy(m, 1)["destination"] = map[string]any{"name": "n", "type": "local", "path": "/mnt/backup", "host": "h"}
		}, "policies[1].destination.host: cannot have a value"},
		{"max_removed without percent", func(m map[string]any) { policy(m, 0)["max_removed"] = "50" }, "policies[0].max_removed:"},
		{"max_removed above 100", func(m map[string]any) { policy(m, 0)["max_removed"] = "101%" }, "policies[0].max_removed:"},
		{"max_removed fraction", func(m map[string]any) { policy(m, 0)["max_removed"] = "0.5%" }, "policies[0].max_removed:"},
		{"max_removed negative", func(m map[string]any) { policy(m, 0)["max_removed"] = "-1%" }, "policies[0].max_removed:"},
		{"relative lock_file", func(m map[string]any) { policy(m, 0)["lock_file"] = "daily.lock" }, "policies[0].lock_file:"},
	}
	for _, tt := range tests {
		t.Run(tt.label, func(t *testing.T) {
			t.Parallel()
			m := base(t)
			tt.change(m)
			_, err := parseTree(t, m)
			if err == nil {
				t.Fatalf("Parse returned no error")
			}
			if !strings.Contains(err.Error(), tt.wantErr) {
				t.Fatalf("Parse returned the error %q, want an error that contains %q", err, tt.wantErr)
			}
		})
	}
}

func TestParse_ValidEdgeValue_ReturnsNoError(t *testing.T) {
	t.Parallel()
	tests := []struct {
		label  string
		change func(m map[string]any)
		check  func(t *testing.T, cfg *config.Config)
	}{
		{"local destination", func(m map[string]any) {
			policy(m, 1)["destination"] = map[string]any{"name": "disk", "type": "local", "path": "/mnt/backup/id"}
		}, func(t *testing.T, cfg *config.Config) {
			want := config.Destination{Name: "disk", Type: config.TypeLocal, Path: "/mnt/backup/id"}
			if cfg.Policies[1].Destination != want {
				t.Errorf("Destination = %+v, want %+v", cfg.Policies[1].Destination, want)
			}
		}},
		{"s3 with region and storage class and no prefix", func(m map[string]any) {
			delete(dest(m, 0), "prefix")
			dest(m, 0)["region"] = "ap-northeast-1"
			dest(m, 0)["storage_class"] = "STANDARD_IA"
		}, func(t *testing.T, cfg *config.Config) {
			d := cfg.Policies[0].Destination
			if d.Prefix != "" || d.Region != "ap-northeast-1" || d.StorageClass != "STANDARD_IA" {
				t.Errorf("Destination = %+v", d)
			}
		}},
		{"s3 without credentials_file", func(m map[string]any) { delete(dest(m, 0), "credentials_file") }, func(t *testing.T, cfg *config.Config) {
			if got, want := cfg.Policies[0].Destination.CredentialsFile, "/etc/zuke/object-storage.credentials"; got != want {
				t.Errorf("CredentialsFile = %q, want %q", got, want)
			}
		}},
		{"remote does not get a credentials file", func(_ map[string]any) {}, func(t *testing.T, cfg *config.Config) {
			if got := cfg.Policies[1].Destination.CredentialsFile; got != "" {
				t.Errorf("CredentialsFile = %q, want none", got)
			}
		}},
		{"max_removed 0%", func(m map[string]any) { policy(m, 0)["max_removed"] = "0%" }, func(t *testing.T, cfg *config.Config) {
			if cfg.Policies[0].MaxRemoved != 0 {
				t.Errorf("MaxRemoved = %d, want 0", cfg.Policies[0].MaxRemoved)
			}
		}},
		{"max_removed 100%", func(m map[string]any) { policy(m, 0)["max_removed"] = "100%" }, func(t *testing.T, cfg *config.Config) {
			if cfg.Policies[0].MaxRemoved != 100 {
				t.Errorf("MaxRemoved = %d, want 100", cfg.Policies[0].MaxRemoved)
			}
		}},
		{"keep_snapshots 1", func(m map[string]any) { policy(m, 0)["keep_snapshots"] = 1 }, func(t *testing.T, cfg *config.Config) {
			if cfg.Policies[0].KeepSnapshots != 1 {
				t.Errorf("KeepSnapshots = %d, want 1", cfg.Policies[0].KeepSnapshots)
			}
		}},
		{"name with all allowed characters", func(m map[string]any) {
			policy(m, 0)["name"] = "Daily_2.v-1"
			source(m, 0, 0)["name"] = "..."
		}, func(t *testing.T, cfg *config.Config) {
			if cfg.Policies[0].Name != "Daily_2.v-1" || cfg.Policies[0].Sources[0].Name != "..." {
				t.Errorf("names = %q, %q", cfg.Policies[0].Name, cfg.Policies[0].Sources[0].Name)
			}
		}},
		{"same source name in different policies", func(m map[string]any) {
			source(m, 1, 0)["name"] = "dump"
		}, func(t *testing.T, cfg *config.Config) {
			if cfg.Policies[1].Sources[0].Name != "dump" {
				t.Errorf("Sources[0].Name = %q", cfg.Policies[1].Sources[0].Name)
			}
		}},
		{"command without timeout", func(m map[string]any) {
			delete(m["before"].([]any)[0].(map[string]any), "timeout")
		}, func(t *testing.T, cfg *config.Config) {
			if cfg.Before[0].Timeout != time.Hour {
				t.Errorf("Timeout = %v, want the default 1h", cfg.Before[0].Timeout)
			}
		}},
		{"token without url", func(m map[string]any) {
			m["server"] = map[string]any{"token": "t"}
		}, func(t *testing.T, cfg *config.Config) {
			if cfg.Server.URL != "" {
				t.Errorf("Server.URL = %q, want empty", cfg.Server.URL)
			}
		}},
	}
	for _, tt := range tests {
		t.Run(tt.label, func(t *testing.T) {
			t.Parallel()
			m := base(t)
			tt.change(m)
			cfg, err := parseTree(t, m)
			if err != nil {
				t.Fatalf("Parse returned an error: %v", err)
			}
			tt.check(t, cfg)
		})
	}
}

func TestParse_NotOneJSONObject_ReturnsError(t *testing.T) {
	t.Parallel()
	valid := `{"service": {"id": "i", "label": "l"}}`
	tests := []struct {
		label string
		data  string
	}{
		{"empty", ""},
		{"spaces", "  \n"},
		{"array", "[]"},
		{"null", "null"},
		{"string", `"zuke"`},
		{"truncated", `{"service": {"id": "i"`},
		{"two values", valid + valid},
		{"trailing text", valid + " x"},
		{"trailing bracket", valid + "}"},
		{"comment", "// comment\n" + valid},
		{"trailing comma", `{"service": {"id": "i", "label": "l"},}`},
	}
	for _, tt := range tests {
		t.Run(tt.label, func(t *testing.T) {
			t.Parallel()
			if cfg, err := config.Parse([]byte(tt.data), "/"); err == nil {
				t.Fatalf("Parse returned no error, cfg = %+v", cfg)
			}
		})
	}
}

func TestParse_TrailingWhitespace_ReturnsNoError(t *testing.T) {
	t.Parallel()
	if _, err := config.Parse([]byte(`{"service": {"id": "i", "label": "l"}}`+"\n\n \t"), "/"); err != nil {
		t.Fatalf("Parse returned an error: %v", err)
	}
}

func TestParse_Property_NameOutsideAllowedCharactersIsRejected(t *testing.T) {
	t.Parallel()
	rapid.Check(t, func(t *rapid.T) {
		name := rapid.OneOf(
			rapid.String(),
			rapid.StringMatching(`[A-Za-z0-9._-]{1,12}`),
			rapid.StringMatching(`[a-z./ %\\\n]{1,6}`),
		).Draw(t, "name")
		allowed := name != "" && name != "." && name != ".." &&
			strings.Trim(name, "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789._-") == ""
		for _, target := range []string{"policy", "source", "destination"} {
			var m map[string]any
			if err := json.Unmarshal([]byte(fullConfig), &m); err != nil {
				t.Fatalf("the test configuration is not valid JSON: %v", err)
			}
			switch target {
			case "policy":
				policy(m, 0)["name"] = name
			case "source":
				source(m, 0, 0)["name"] = name
			default:
				dest(m, 0)["name"] = name
			}
			data, err := json.Marshal(m)
			if err != nil {
				t.Fatalf("marshal the test configuration: %v", err)
			}
			_, err = config.Parse(data, "/etc/zuke")
			if allowed && err != nil {
				t.Fatalf("%s name %q: Parse returned an error: %v", target, name, err)
			}
			if !allowed && err == nil {
				t.Fatalf("%s name %q: Parse returned no error", target, name)
			}
		}
	})
}

func TestLoad_File_UsesDirectoryOfFileForLockFile(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	path := filepath.Join(dir, "zuke.json")
	if err := os.WriteFile(path, []byte(fullConfig), 0o600); err != nil {
		t.Fatal(err)
	}
	cfg, err := config.Load(path)
	if err != nil {
		t.Fatalf("Load returned an error: %v", err)
	}
	if want := filepath.Join(dir, "daily.lock"); cfg.Policies[0].LockFile != want {
		t.Fatalf("LockFile = %q, want %q", cfg.Policies[0].LockFile, want)
	}
}

func TestLoad_File_UsesDirectoryOfFileForCredentialsFile(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	path := filepath.Join(dir, "zuke.json")
	withoutPath := strings.Replace(fullConfig, `"credentials_file": "/path/to/zuke/object-storage.credentials"`, `"region": "r"`, 1)
	if withoutPath == fullConfig {
		t.Fatal("the test configuration has no credentials_file to remove")
	}
	if err := os.WriteFile(path, []byte(withoutPath), 0o600); err != nil {
		t.Fatal(err)
	}
	cfg, err := config.Load(path)
	if err != nil {
		t.Fatalf("Load returned an error: %v", err)
	}
	if want := filepath.Join(dir, "object-storage.credentials"); cfg.Policies[0].Destination.CredentialsFile != want {
		t.Fatalf("CredentialsFile = %q, want %q", cfg.Policies[0].Destination.CredentialsFile, want)
	}
}

func TestLoad_MissingFile_ReturnsError(t *testing.T) {
	t.Parallel()
	if _, err := config.Load(filepath.Join(t.TempDir(), "zuke.json")); err == nil {
		t.Fatal("Load returned no error")
	}
}

func TestLoad_InvalidFile_ErrorNamesTheFile(t *testing.T) {
	t.Parallel()
	path := filepath.Join(t.TempDir(), "zuke.json")
	if err := os.WriteFile(path, []byte(`{"service": {"id": "i"}}`), 0o600); err != nil {
		t.Fatal(err)
	}
	_, err := config.Load(path)
	if err == nil || !strings.Contains(err.Error(), path) || !strings.Contains(err.Error(), "service.label") {
		t.Fatalf("Load returned the error %v, want an error that names the file and the field", err)
	}
}

func env(values map[string]string) func(string) string {
	return func(key string) string { return values[key] }
}

func TestFind_Flag_WinsOverEnvironmentAndCurrentDirectory(t *testing.T) {
	dir := t.TempDir()
	t.Chdir(dir)
	if err := os.WriteFile(config.DefaultFileName, []byte("{}"), 0o600); err != nil {
		t.Fatal(err)
	}
	got, err := config.Find("/flag/zuke.json", env(map[string]string{config.EnvVar: "/env/zuke.json"}))
	if err != nil || got != "/flag/zuke.json" {
		t.Fatalf("Find = %q, %v, want the path of the flag", got, err)
	}
}

func TestFind_Environment_WinsOverCurrentDirectory(t *testing.T) {
	dir := t.TempDir()
	t.Chdir(dir)
	if err := os.WriteFile(config.DefaultFileName, []byte("{}"), 0o600); err != nil {
		t.Fatal(err)
	}
	got, err := config.Find("", env(map[string]string{config.EnvVar: "/env/zuke.json"}))
	if err != nil || got != "/env/zuke.json" {
		t.Fatalf("Find = %q, %v, want the path of the environment variable", got, err)
	}
}

func TestFind_CurrentDirectory_IsUsedLast(t *testing.T) {
	dir := t.TempDir()
	t.Chdir(dir)
	if err := os.WriteFile(config.DefaultFileName, []byte("{}"), 0o600); err != nil {
		t.Fatal(err)
	}
	got, err := config.Find("", env(nil))
	if err != nil || got != config.DefaultFileName {
		t.Fatalf("Find = %q, %v, want %q", got, err, config.DefaultFileName)
	}
}

func TestFind_NoCandidate_ReturnsError(t *testing.T) {
	t.Chdir(t.TempDir())
	got, err := config.Find("", env(nil))
	if err == nil {
		t.Fatalf("Find = %q, want an error", got)
	}
}

func TestParse_FullConfig_ServerCopyIsTheFileWithoutItsSecrets(t *testing.T) {
	t.Parallel()
	cfg, err := config.Parse([]byte(fullConfig), "/etc/zuke")
	if err != nil {
		t.Fatalf("Parse returned an error: %v", err)
	}

	var got any
	if err := json.Unmarshal(cfg.ServerCopy, &got); err != nil {
		t.Fatalf("ServerCopy is not JSON: %v", err)
	}
	want := base(t)
	delete(want["server"].(map[string]any), "token")
	command := policy(want, 1)["before"].([]any)[0].(map[string]any)
	command["env"] = map[string]any{"A": nil}
	if !reflect.DeepEqual(got, any(want)) {
		t.Errorf("ServerCopy is\n%s\nwant the file without server.token and with null for each value of env", cfg.ServerCopy)
	}
}

func TestParse_FirstConfig_ServerCopyHasOnlyTheFieldsOfTheFile(t *testing.T) {
	t.Parallel()
	data := `{"server": {"token": "secret", "url": "https://zuke.example.org"}, "service": {"label": "<A & B>", "id": "id-1"}}`
	cfg, err := config.Parse([]byte(data), "/etc/zuke")
	if err != nil {
		t.Fatalf("Parse returned an error: %v", err)
	}

	want := `{"service":{"id":"id-1","label":"<A & B>"},"server":{"url":"https://zuke.example.org"}}`
	if string(cfg.ServerCopy) != want {
		t.Errorf("ServerCopy is\n%s\nwant\n%s", cfg.ServerCopy, want)
	}
}

func TestParse_NoServer_ServerCopyHasNoServer(t *testing.T) {
	t.Parallel()
	cfg, err := config.Parse([]byte(`{"service": {"id": "id-1", "label": "L"}}`), "/etc/zuke")
	if err != nil {
		t.Fatalf("Parse returned an error: %v", err)
	}

	if want := `{"service":{"id":"id-1","label":"L"}}`; string(cfg.ServerCopy) != want {
		t.Errorf("ServerCopy is %s, want %s", cfg.ServerCopy, want)
	}
}

// TestParse_Property_ServerCopyHasNoSecret puts random secrets in every
// field that can have one, and checks that the copy has none of them.
func TestParse_Property_ServerCopyHasNoSecret(t *testing.T) {
	t.Parallel()
	rapid.Check(t, func(rt *rapid.T) {
		// A secret starts with a text that no other value of the test
		// configuration has.
		secret := func(label string) string {
			return "SECRET-" + rapid.StringMatching(`[A-Za-z0-9+/=<>&"\\]{1,20}`).Draw(rt, label)
		}
		names := rapid.SliceOfNDistinct(rapid.StringMatching(`[A-Z][A-Z0-9_]{0,10}`), 0, 4, rapid.ID).Draw(rt, "names")
		env := map[string]any{}
		for _, name := range names {
			env[name] = secret("value of " + name)
		}
		m := map[string]any{}
		if err := json.Unmarshal([]byte(fullConfig), &m); err != nil {
			rt.Fatalf("%v", err)
		}
		m["server"].(map[string]any)["token"] = secret("token")
		m["before"].([]any)[0].(map[string]any)["env"] = env
		policy(m, 0)["before"] = []any{map[string]any{"command": []any{"/bin/true"}, "env": env}}
		policy(m, 1)["before"].([]any)[0].(map[string]any)["env"] = env
		data, err := json.Marshal(m)
		if err != nil {
			rt.Fatalf("%v", err)
		}

		cfg, err := config.Parse(data, "/etc/zuke")
		if err != nil {
			rt.Fatalf("Parse returned an error: %v", err)
		}

		if strings.Contains(string(cfg.ServerCopy), "SECRET-") {
			rt.Fatalf("ServerCopy has a secret: %s", cfg.ServerCopy)
		}
		var got struct {
			Before   []struct{ Env map[string]any }
			Policies []struct {
				Before []struct{ Env map[string]any }
			}
		}
		if err := json.Unmarshal(cfg.ServerCopy, &got); err != nil {
			rt.Fatalf("ServerCopy is not JSON: %v", err)
		}
		for _, e := range []map[string]any{got.Before[0].Env, got.Policies[0].Before[0].Env, got.Policies[1].Before[0].Env} {
			if len(e) != len(names) {
				rt.Fatalf("the copy has the environment %v, want the names %q", e, names)
			}
			for _, name := range names {
				if value, ok := e[name]; !ok || value != nil {
					rt.Fatalf("the copy has %v for the variable %q, want null", value, name)
				}
			}
		}
		// zuke still gets the values.
		if len(names) > 0 && cfg.Before[0].Env[names[0]] != env[names[0]] {
			rt.Fatalf("the parsed command has the environment %v", cfg.Before[0].Env)
		}
	})
}
