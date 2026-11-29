export type MascotActivity = 'thinking' | 'writing';

interface MascotProps {
  pose?: 'icon' | 'idle' | MascotActivity;
  className: string;
}

export function Mascot({ pose = 'icon', className }: MascotProps) {
  return <img className={className} src={`/mascot/${pose}.svg`} alt="" draggable={false} />;
}
