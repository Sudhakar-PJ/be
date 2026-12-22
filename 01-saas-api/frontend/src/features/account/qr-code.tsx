import { useMemo } from "react";
import { encode } from "uqr";

/**
 * A QR code for `value`, drawn as SVG from the module matrix (no HTML string injected).
 * Always dark on white with a 4-module quiet zone, so phone cameras read it in dark mode too.
 * `value` stays in component props only: it may hold a secret (an otpauth:// URI).
 */
export function QrCode({
  value,
  label,
  size = 192,
}: {
  value: string;
  label: string;
  size?: number;
}) {
  const { path, width } = useMemo(() => {
    const { data } = encode(value, { ecc: "M", border: 4 });
    let d = "";
    data.forEach((row, y) => {
      row.forEach((dark, x) => {
        if (dark) d += `M${String(x)} ${String(y)}h1v1h-1z`;
      });
    });
    return { path: d, width: data.length };
  }, [value]);

  return (
    <svg
      role="img"
      aria-label={label}
      viewBox={`0 0 ${String(width)} ${String(width)}`}
      width={size}
      height={size}
      shapeRendering="crispEdges"
      className="rounded-md border"
    >
      {/* Fixed, not theme tokens: a QR code must stay dark on light in both themes to scan. */}
      <rect width={width} height={width} fill="white" />
      <path d={path} fill="black" />
    </svg>
  );
}
