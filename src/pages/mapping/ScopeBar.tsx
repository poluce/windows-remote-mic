/**
 * 作用范围选择器：全局 + 每一份应用配置。
 *
 * 全局固定黑底。自建配置默认白底，双击挑过颜色后才用那一色。
 * × 在胶囊里面。双击名称打开编辑弹窗。
 */
import { readableTextColor } from "./iconColor";
export type ScopeItem = {
  id: string;
  label: string;
  /** 用户双击挑过的颜色。没挑过就不用，自建配置保持白底。 */
  color?: string;
  colorCustom?: boolean;
  removable: boolean;
};

export function ScopeBar({
  items,
  active,
  onSelect,
  onEdit,
  onRemove,
  onNew,
}: {
  items: ScopeItem[];
  active: string;
  onSelect: (id: string) => void;
  onEdit: (item: ScopeItem) => void;
  onRemove: (item: ScopeItem) => void;
  onNew: () => void;
}) {
  return (
    <div className="scope-bar">
      {items.map((item) => {
        const picked = Boolean(item.colorCustom && item.color);
        const style = picked
          ? {
              background: item.color,
              color: readableTextColor(item.color!),
              borderColor: "transparent",
            }
          : undefined;
        if (!item.removable) {
          return (
            <button
              key={item.id}
              type="button"
              className={`scope-pill scope-global${item.id === active ? " active" : ""}`}
              onClick={() => onSelect(item.id)}
            >
              {item.label}
            </button>
          );
        }
        return (
          <span
            className={`scope-pill scope-item${item.id === active ? " active" : ""}${picked ? " picked" : ""}`}
            key={item.id}
            style={style}
          >
            <button
              type="button"
              className="scope-name"
              title="双击编辑"
              onClick={() => onSelect(item.id)}
              onDoubleClick={() => onEdit(item)}
            >
              {item.label}
            </button>
            <button
              type="button"
              className="scope-remove"
              title="删除这份配置"
              aria-label={`删除「${item.label}」的配置`}
              onClick={() => onRemove(item)}
            >
              ×
            </button>
          </span>
        );
      })}

      <button type="button" className="scope-pill new" onClick={onNew}>
        + 新建应用
      </button>
    </div>
  );
}
