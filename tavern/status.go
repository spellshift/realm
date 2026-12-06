package main

import (
	"encoding/json"
	"net/http"
)

type Status struct {
	OKStatusText string `json:"OKStatusText"`
	Pubkey       string `json:"Pubkey"`
	Version      string `json:"version"`
}

// OKStatusText is the body returned by the status handler when everything is running as expected.
const OKStatusText = "RUNNING"

func newStatusHandler(pubkey string) http.HandlerFunc {
	res, err := json.Marshal(Status{
		OKStatusText: OKStatusText,
		Pubkey:       pubkey,
		Version:      Version,
	})
	if err != nil {
		panic(err)
	}

	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, err := w.Write(res)
		if err != nil {
			panic(err)
		}
	})
}
