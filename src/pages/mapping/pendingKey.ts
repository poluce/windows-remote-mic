/** 总览点某一键跳进映射页时，带上要选中的按键。映射页读一次就清掉。 */
let pending: string | null = null;

export function setPendingMapKey(key: string) {
  pending = key;
}

export function takePendingMapKey(): string | null {
  const key = pending;
  pending = null;
  return key;
}
