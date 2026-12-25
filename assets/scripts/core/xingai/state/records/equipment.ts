interface EquipmentKind {
  readonly category_code: number;
  readonly type?: number;
  readonly growth?: number;
}

const accessoryGroups: Readonly<Record<number, readonly number[]>> = {
  12: [18, 19, 26],
  2: [4, 19],
  3: [12],
};

export function canEquip(
  item: EquipmentKind,
  classId: number,
  equipFlags?: readonly number[],
): boolean {
  if (item.category_code < 2) return !!equipFlags?.[item.type ?? -1];
  if (item.category_code !== 2) return false;

  const family =
    classId <= 59 ? Math.floor(classId / 3) : classId <= 79 ? classId - 40 : 40;
  const allowed = item.growth ?? 0xff;
  return (
    allowed === 0xff ||
    allowed === family ||
    (accessoryGroups[family]?.includes(allowed) ?? false)
  );
}
