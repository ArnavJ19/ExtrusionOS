// FS-35: one label in the chosen language, with the other underneath when the person asked for both. No browser code, so
// server-rendered pages can use it too.
export function Bi({ main, other, start = false }: { main: string; other: string | null; start?: boolean }) {
  return <span className={`inline-flex flex-col leading-tight ${start ? "items-start text-left" : "items-center"}`}><span>{main}</span>{other ? <span className="mt-0.5 text-[0.7em] font-semibold opacity-75">{other}</span> : null}</span>;
}
