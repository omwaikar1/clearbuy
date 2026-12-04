import type {
  AblationRow,
  BenchmarkData,
  BenchmarkMethodRow,
  BenchmarkRoomSample,
  FailureAuditItem,
} from "../types/clearbuy";

/* eslint-disable @typescript-eslint/no-explicit-any */

function median(values: number[]): number {
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

/**
 * Turn the backend's `GET /api/benchmark` payload (the raw `eval/results.json`) into the shape
 * the benchmark drawer renders. Returns null when the payload has no usable rooms, so the caller
 * can decide what to show instead of silently inventing numbers.
 */
export function adaptBenchmark(raw: any, apiBase: string): BenchmarkData | null {
  const rooms: any[] = Array.isArray(raw?.rooms) ? raw.rooms : [];
  const comparison: any[] = Array.isArray(raw?.three_way_comparison) ? raw.three_way_comparison : [];
  if (rooms.length === 0 || comparison.length === 0) return null;

  const errors = rooms.map((r) => Number(r.abs_scale_error_in)).filter((n) => Number.isFinite(n));
  const medianErr = errors.length ? median(errors) : null;
  const nyuCount = rooms.filter((r) => String(r.source ?? "").toLowerCase().includes("nyu")).length;

  const comparison_rows: BenchmarkMethodRow[] = comparison.map((row, i) => {
    const isClearBuy = i === comparison.length - 1;
    return {
      method: String(row.system ?? "").replace(/\s*·\s*/, ": ").trim(),
      real_buyable_sku_pct: Number(row.real_buyable_skus_pct ?? 0),
      physical_fit_pass_pct: Number(row.kinect_fit_pass_pct ?? 0),
      budget_compliance_pct: Number(row.strict_budget_pass_pct ?? 0),
      visual_qa_pass_pct: null,
      median_scale_err_in:
        isClearBuy && medianErr !== null ? `±${medianErr.toFixed(2)}" median` : "N/A (uncalibrated)",
    };
  });

  const abl = raw?.thinking_level_ablation;
  const ablation_rows: AblationRow[] = abl
    ? [
        {
          model_config: `${abl.model} (thinking_level=low)`,
          multi_anchor_err_in: `±${Number(abl.neon_low_scale_mae_in).toFixed(1)}" MAE`,
          coupled_bundle_pass_pct: null,
          avg_latency_s: null,
        },
        {
          model_config: `${abl.model} (thinking_level=xhigh)`,
          multi_anchor_err_in: `±${Number(abl.neon_xhigh_scale_mae_in).toFixed(1)}" MAE`,
          coupled_bundle_pass_pct: null,
          avg_latency_s: null,
        },
      ]
    : [];

  const base = apiBase.replace(/\/$/, "");
  const room_samples: BenchmarkRoomSample[] = rooms.map((r) => {
    const layer2 = Number(r.calibration_layer) === 2;
    const imageUrl = r.image_url ? String(r.image_url) : undefined;
    return {
      room_id: String(r.room_id),
      room_label: String(r.title ?? r.room_id),
      image_url: imageUrl && imageUrl.startsWith("/") ? `${base}${imageUrl}` : imageUrl,
      kinect_gt_width_in: Number(r.kinect_gt_width_in),
      clearbuy_est_width_in: Number(r.clearbuy_est_width_in),
      error_in: Number(r.abs_scale_error_in),
      calibration_layer: layer2 ? "Layer 2 (Depth+EXIF)" : "Layer 1 (Anchor)",
      chosen_sku: String(r.chosen_sku?.title ?? "No product chosen").slice(0, 70),
      blocked_sku: r.blocked_sku_example?.title ? String(r.blocked_sku_example.title).slice(0, 70) : null,
      status: layer2 ? "FALLBACK_PASS" : "PASS",
      note: String(r.calibration_summary ?? ""),
    };
  });

  const failure_audits: FailureAuditItem[] = (Array.isArray(raw?.where_it_still_breaks) ? raw.where_it_still_breaks : []).map(
    (f: any, i: number) => ({
      id: `fail-${i + 1}`,
      title: String(f.failure_mode ?? ""),
      room_ref: String(f.caught_on ?? ""),
      what_broke: `Status: ${f.status ?? "unknown"}.`,
      how_we_fixed_it: String(f.mitigation ?? ""),
    }),
  );

  return {
    rooms_tested: Number(raw.rooms_tested ?? rooms.length),
    dataset_label: `${nyuCount} NYU Depth V2 Kinect rooms + ${rooms.length - nyuCount} apartment rooms`,
    comparison_rows,
    ablation_rows,
    qa_catch_rate_pct: Number(abl?.decisions_qa_catch_rate_pct ?? 0),
    room_samples,
    failure_audits,
  };
}
