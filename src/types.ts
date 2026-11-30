export type Scene = {
  id: string;
  durationSec: number;
  type: 'title' | 'text' | 'bullets' | 'outro';
  kicker?: string;
  text?: string;
  items?: string[];
};
export type Timeline = {
  meta: {title: string; lang: string; dir: 'rtl' | 'ltr'; fps: number};
  theme: {bg1: string; bg2: string; accent: string; text: string; muted: string};
  scenes: Scene[];
};
export type Props = {timeline: Timeline};
