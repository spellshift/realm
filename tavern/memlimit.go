package main

import (
	"errors"
	"math"
	"os"

	"github.com/KimMachineGun/automemlimit/memlimit"
	"realm.pub/tavern/internal/logging"
)

const defaultMemoryLimitRatio = 0.80

var memlimitLog = logging.For("app.memlimit")

func configureMemoryLimit(opts ...memlimit.Option) {
	_, _ = applyMemoryLimit(opts...)
}

func applyMemoryLimit(opts ...memlimit.Option) (int64, error) {
	setOpts := make([]memlimit.Option, 0, len(opts)+2)
	setOpts = append(setOpts,
		memlimit.WithRatio(defaultMemoryLimitRatio),
		memlimit.WithProvider(memlimit.FromCgroup),
	)
	setOpts = append(setOpts, opts...)

	limit, err := memlimit.Set(setOpts...)
	if err != nil {
		if errors.Is(err, memlimit.ErrNoCgroup) || errors.Is(err, memlimit.ErrCgroupsNotSupported) {
			memlimitLog.Debug("skipping automatic GOMEMLIMIT outside cgroup", "error", err)
			return limit, nil
		}
		memlimitLog.Warn("failed to configure automatic GOMEMLIMIT", "error", err)
		return limit, err
	}

	if val := os.Getenv("GOMEMLIMIT"); val != "" {
		memlimitLog.Info("GOMEMLIMIT is already set, skipping automatic configuration", "gomemlimit", val)
		return limit, nil
	}

	if os.Getenv("AUTOMEMLIMIT") == "off" {
		memlimitLog.Debug("AUTOMEMLIMIT is off, skipping automatic configuration")
		return limit, nil
	}

	if limit == math.MaxInt64 {
		memlimitLog.Debug("no cgroup memory limit detected, leaving GOMEMLIMIT unset")
		return limit, nil
	}

	memlimitLog.Info("configured automatic GOMEMLIMIT", "gomemlimit_bytes", limit)
	return limit, nil
}
