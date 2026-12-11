package api

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"sync/atomic"
	"time"
)

type Worker struct {
	BaseURL         string
	Client          *http.Client
	InternalToken   string
	callsTotal      atomic.Int64
	errorsTotal     atomic.Int64
	durationMsTotal atomic.Int64
}
type WorkerError struct {
	Status int
	Detail any
}

func (e *WorkerError) Error() string { return fmt.Sprintf("AI worker returned HTTP %d", e.Status) }
func NewWorker(baseURL string) *Worker {
	return NewWorkerWithToken(baseURL, "")
}
func NewWorkerWithToken(baseURL, internalToken string) *Worker {
	return &Worker{
		BaseURL:       strings.TrimRight(baseURL, "/"),
		Client:        &http.Client{Timeout: 5 * time.Minute},
		InternalToken: strings.TrimSpace(internalToken),
	}
}

func (w *Worker) call(ctx context.Context, method, path, contentType string, body io.Reader, result any) error {
	start := time.Now()
	w.callsTotal.Add(1)
	defer func() { w.durationMsTotal.Add(time.Since(start).Milliseconds()) }()

	request, err := http.NewRequestWithContext(ctx, method, w.BaseURL+path, body)
	if err != nil {
		w.errorsTotal.Add(1)
		return err
	}
	if contentType != "" {
		request.Header.Set("Content-Type", contentType)
	}
	if w.InternalToken != "" {
		request.Header.Set("X-Internal-Token", w.InternalToken)
	}
	response, err := w.Client.Do(request)
	if err != nil {
		w.errorsTotal.Add(1)
		return &WorkerError{503, "The AI worker is unavailable. Start the Python service and try again."}
	}
	defer response.Body.Close()
	limited := io.LimitReader(response.Body, 64<<20)
	if response.StatusCode >= 400 {
		w.errorsTotal.Add(1)
		var data struct {
			Detail any `json:"detail"`
		}
		if err := json.NewDecoder(limited).Decode(&data); err != nil || data.Detail == nil {
			data.Detail = "The AI worker rejected the request."
		}
		return &WorkerError{response.StatusCode, data.Detail}
	}
	if err := json.NewDecoder(limited).Decode(result); err != nil {
		w.errorsTotal.Add(1)
		return &WorkerError{502, "The AI worker returned an invalid response."}
	}
	return nil
}
func (w *Worker) JSON(ctx context.Context, method, path string, input, result any) error {
	var body io.Reader
	if input != nil {
		raw, err := json.Marshal(input)
		if err != nil {
			return err
		}
		body = bytes.NewReader(raw)
	}
	return w.call(ctx, method, path, "application/json", body, result)
}
