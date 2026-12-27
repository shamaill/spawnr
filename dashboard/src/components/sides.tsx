export type Side = 'before' | 'after';

export const SIDES: Record<Side, { name: string; meaning: string; label: string; frame: string }> =
  {
    before: {
      name: 'Before',
      meaning: 'without this PR',
      label: 'bg-sky-800 text-white',
      frame: 'border-sky-800',
    },
    after: {
      name: 'After',
      meaning: 'with this PR',
      label: 'bg-violet-800 text-white',
      frame: 'border-violet-800',
    },
  };

/** The colour only helps. The word always says which side it is. */
export function SideLabel({ side }: { side: Side }) {
  return (
    <span className={`rounded-md px-3 py-1 font-bold uppercase ${SIDES[side].label}`}>
      {SIDES[side].name}
    </span>
  );
}
