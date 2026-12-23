/** One row of the turn line. The line starts at this agent's lane and ends at the next agent's, where the next row picks it up. */
const DOT_Y = 12;

export function LaneRow({ lanes, from, to, line = true, current = false, index = 0, children }: {
  lanes: string[]; from: string; to: string; line?: boolean; current?: boolean; index?: number; children: React.ReactNode;
}) {
  const gap = lanes.length > 1 ? Math.min(20, 64 / (lanes.length - 1)) : 0;
  const x = (id: string) => 11 + Math.max(0, lanes.indexOf(id)) * gap;
  const width = 22 + Math.max(0, lanes.length - 1) * gap;
  const [a, b] = [x(from), x(to)];
  const path = a === b ? `M${a} 0V100` : `M${a} 0V52C${a} 82 ${b} 70 ${b} 100`;
  return (
    <li className="relative" style={{ paddingLeft: width + 14, "--i": index } as React.CSSProperties}>
      {line && (
        <svg aria-hidden="true" className="absolute left-0 h-full overflow-visible" style={{ top: DOT_Y, width }} viewBox={`0 0 ${width} 100`} preserveAspectRatio="none">
          <path className="lane-path" d={path} stroke="var(--edge)" strokeWidth={11} />
          <path className="lane-path" d={path} stroke="var(--turn)" strokeWidth={6} />
        </svg>
      )}
      <span
        aria-hidden="true"
        className={"absolute z-1 rounded-full border-[3px] border-(--edge) " + (current ? "bg-turn" : "bg-white")}
        style={{ width: current ? 22 : 17, height: current ? 22 : 17, left: a - (current ? 11 : 8.5), top: DOT_Y - (current ? 11 : 8.5) + (current ? 6 : 0) }}
      />
      {children}
    </li>
  );
}
