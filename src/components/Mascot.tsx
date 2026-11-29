export type MascotActivity = 'answer' | 'draft' | 'edit' | 'review';

interface MascotProps {
  pose?: 'icon' | 'idle' | 'thinking' | 'writing';
  className: string;
}

export function Mascot({ pose = 'icon', className }: MascotProps) {
  return <img className={className} src={`/mascot/${pose}.svg`} alt="" draggable={false} />;
}
