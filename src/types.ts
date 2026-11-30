export type Scene = {
  id: string;
  durationSec: number;
  type: 'title' | 'text' | 'bullets' | 'outro';
  kicker?: string;
  text?: string;
  /** Optional shorter text per ratio key, e.g. {"1:1": "..."} */
  textByRatio?: Partial<Record<'9:16' | '16:9' | '1:1' | '4:5', string>>;
  items?: string[];
};
export type Timeline = {
  meta: {title: string; lang: string; dir: 'rtl' | 'ltr'; fps: number};
  theme: {bg1: string; bg2: string; accent: string; text: string; muted: string};
  scenes: Scene[];
};
export type Props = {timeline: Timeline};
