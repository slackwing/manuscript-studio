package httperr

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestWrite_IsJSONWithTheMessage(t *testing.T) {
	rec := httptest.NewRecorder()
	Write(rec, http.StatusBadRequest, "Invalid note_id")
	if rec.Code != 400 || rec.Header().Get("Content-Type") != "application/json" {
		t.Fatalf("status %d, type %q", rec.Code, rec.Header().Get("Content-Type"))
	}
	var body map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatalf("not JSON: %q", rec.Body.String())
	}
	if body["error"] != "Invalid note_id" || len(body) != 1 {
		t.Errorf("body = %v", body)
	}
}

func TestWriteCode_CarriesCodeAndExtrasButNeverOverridesThem(t *testing.T) {
	rec := httptest.NewRecorder()
	WriteCode(rec, http.StatusConflict, "stale", "Reload to see the new version.",
		map[string]any{"latest_id": 7, "error": "ignored", "code": "ignored"})
	var body map[string]any
	_ = json.Unmarshal(rec.Body.Bytes(), &body)
	if rec.Code != 409 || body["code"] != "stale" || body["error"] != "Reload to see the new version." || body["latest_id"] != float64(7) {
		t.Errorf("status %d, body %v", rec.Code, body)
	}
}
