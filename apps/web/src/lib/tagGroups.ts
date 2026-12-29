/** Tags carry their group as a prefix, such as `character:アオ`. */
export const groups = [
  { prefix: "character:", title: "キャラクター" },
  { prefix: "category:", title: "カテゴリ" },
  { prefix: "", title: "自由タグ" },
] as const;

export function groupOf(tag: string) {
  return groups.find(group => tag.startsWith(group.prefix))!;
}

export function tagLabel(tag: string) {
  return tag.slice(groupOf(tag).prefix.length);
}
