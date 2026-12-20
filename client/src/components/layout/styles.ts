/**
 * Shared Tailwind class strings for the v2.2 pages (same palette as Post & send):
 * primary #1f4fd6, ink #111418, muted #4a525d, line #e3e6ea; warning #7a4a00 on #fff7e6;
 * critical #8a1f17 on #fdecea; ok #1d6b3a. Targets are at least 44px tall.
 */
export const btnPrimary = 'inline-flex items-center justify-center gap-2 min-h-[44px] px-4 rounded-lg text-sm font-semibold text-white bg-[#1f4fd6] hover:bg-[#1a43b8] disabled:opacity-50 disabled:cursor-not-allowed';
export const btnSecondary = 'inline-flex items-center justify-center gap-2 min-h-[44px] px-4 rounded-lg text-sm font-semibold border border-[#d5d9df] bg-white text-[#111418] hover:bg-gray-50 disabled:opacity-50 disabled:cursor-not-allowed';
export const btnGhost = 'inline-flex items-center justify-center gap-2 min-h-[44px] px-3 rounded-lg text-sm font-semibold text-[#1f4fd6] hover:bg-[#eef2fd] disabled:opacity-50';
export const card = 'bg-white border border-[#e3e6ea] rounded-xl';
export const sectionCard = 'bg-white border border-[#e3e6ea] rounded-xl p-[18px] flex flex-col gap-3.5';
export const h1 = 'm-0 text-[32px] leading-[1.05] font-bold text-[#111418] tracking-tight';
export const h2 = 'm-0 text-lg font-semibold text-[#111418]';
export const muted = 'text-[#4a525d]';
export const label = 'min-w-0 flex flex-col gap-1.5 text-[13px] font-semibold text-[#111418]';
export const input = 'min-h-[44px] px-3 rounded-lg border border-[#c9ced6] bg-white text-base font-normal text-[#111418] focus:outline-none focus:ring-2 focus:ring-[#1f4fd6]';
/** A field that fills its grid column without overflowing it. */
export const inputFull = 'w-full min-w-0 box-border min-h-[44px] px-3 rounded-lg border border-[#c9ced6] bg-white text-base font-normal text-[#111418] focus:outline-none focus:ring-2 focus:ring-[#1f4fd6]';
export const warnBox = 'text-[13px] text-[#7a4a00] bg-[#fff7e6] rounded-lg px-3 py-2.5';
export const critBox = 'text-[13px] text-[#8a1f17] bg-[#fdecea] rounded-lg px-3 py-2.5';
export const infoBox = 'text-[13px] text-[#3b4450] bg-[#f6f7f9] rounded-lg px-3 py-2.5';
export const okText = 'text-[#1d6b3a]';
export const warnText = 'text-[#7a4a00]';
export const critText = 'text-[#b42318]';

/** Segmented control button (use with aria-pressed). */
export const seg = (on: boolean) =>
  `min-h-[44px] px-4 text-sm font-semibold border-0 ${on ? 'bg-[#111418] text-white' : 'bg-white text-[#111418] hover:bg-gray-50'}`;
export const segGroup = 'inline-flex flex-wrap border border-[#d5d9df] rounded-lg overflow-hidden divide-x divide-[#d5d9df] w-fit';

export const ROLE_CHIP: Record<string, { label: string; bg: string; fg: string }> = {
  cls: { label: 'CLS', bg: '#e8eefc', fg: '#1c3d99' },
  mlt: { label: 'MLT', bg: '#e6f4ea', fg: '#185c2e' },
  admin: { label: 'Supervisor', bg: '#eceff3', fg: '#263241' },
};
