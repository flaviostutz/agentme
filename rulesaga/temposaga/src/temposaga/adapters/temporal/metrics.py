"""Sends metric records to OpenTelemetry through the meters of the Temporal SDK."""

import logging
import os
import socket
from collections.abc import Callable, Mapping
from typing import Any

from temporalio.common import MetricMeter
from temporalio.runtime import OpenTelemetryConfig, Runtime, TelemetryConfig

from temposaga.app.facts.metrics import COUNTER, ENGINE_METRICS, HISTOGRAM, Record, histogram_buckets

LOG = logging.getLogger(__name__)


def metrics_runtime(url: str, **options: Any) -> Runtime:
    """A runtime that pushes metrics to `url`; `options` are those of `OpenTelemetryConfig` and win."""
    options["histogram_bucket_overrides"] = {
        **histogram_buckets(),
        **(options.get("histogram_bucket_overrides") or {}),
    }
    metrics = OpenTelemetryConfig(url=url, **options)
    labels = {"instance": f"{socket.gethostname()}-{os.getpid()}"}
    return Runtime(telemetry=TelemetryConfig(metrics=metrics, global_tags=labels))


def emit(meter: Callable[[], MetricMeter], records: list[Record], labels: Mapping[str, str]) -> None:
    """Record each record with `labels` added. Never raises: in a workflow that would stop the session."""
    for record in records:
        try:
            _record(meter(), record, labels)
        except Exception as error:  # noqa: BLE001 - metrics must not stop anything
            LOG.warning("metric not recorded: %s", type(error).__name__)


def _record(meter: MetricMeter, record: Record, labels: Mapping[str, str]) -> None:
    name, value, extra, *described = record
    attributes = {**extra, **labels}
    if described:  # a metric of a rule
        meter.create_counter(name, described[0]).add(value, attributes)
        return
    metric = ENGINE_METRICS[name]
    unit = metric.unit or None
    if metric.kind == COUNTER:
        meter.create_counter(name, metric.description, unit).add(value, attributes)
    elif metric.kind == HISTOGRAM:
        meter.create_histogram(name, metric.description, unit).record(value, attributes)
    else:
        meter.create_gauge(name, metric.description, unit).set(value, attributes)
