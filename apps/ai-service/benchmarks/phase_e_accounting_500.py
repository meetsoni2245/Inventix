"""Fresh corrected accounting reproduction of the historical 500×30 workload."""

from __future__ import annotations

import argparse
import json
from datetime import datetime, timezone
from pathlib import Path

from benchmarks.forecasting_benchmark import benchmark_scenario, host_facts


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    if args.output.exists():
        raise FileExistsError(f"refusing to overwrite Phase E artifact: {args.output}")
    print("running fresh 500-product × 30-day corrected accounting workload", flush=True)
    result = benchmark_scenario(500, 30, repeats=1)
    artifact = {
        "created_at_utc": datetime.now(timezone.utc).isoformat(),
        "synthetic_only": True,
        "environment": host_facts(),
        "historical_phase_d_counts_preserved": {
            "input_products": 500,
            "selection_outcomes": 497,
            "selected": 398,
            "no_eligible_candidate": 99,
            "old_timing_samples": 494,
        },
        "corrected_measurement": result,
        "accounting_gate": {
            "input_reconciles": result.get("product_accounting", {}).get("input_equals_prepared_plus_excluded"),
            "prepared_reconciles_to_response": result.get("product_accounting", {}).get("prepared_equals_response_plus_missing"),
            "selection_outcomes_reconcile": result.get("product_accounting", {}).get("selection_outcomes_reconcile_with_response"),
            "timing_samples_reconcile": result.get("product_accounting", {}).get("timing_samples_match_prepared_count"),
        },
    }
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(artifact, indent=2, allow_nan=False), encoding="utf-8")
    print(json.dumps({"output": str(args.output), "accounting": artifact["accounting_gate"]}))


if __name__ == "__main__":
    main()
