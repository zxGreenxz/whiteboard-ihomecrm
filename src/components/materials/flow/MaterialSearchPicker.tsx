import { useCallback, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { Check, Plus, Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { searchMaterials } from "@/lib/materials/match";
import { foldMaterialText } from "@/lib/materials/text";
import { formatQuantity } from "@/lib/materials/quantity";
import type { MatchMaterial, NewMaterialInput } from "@/types/materialFlow";

export interface MaterialSearchPickerProps {
  materials: readonly MatchMaterial[];
  value: string | null;
  newName?: string | null;
  onPick: (materialId: string) => void;
  onCreate?: (material: NewMaterialInput) => void;
  onClose?: () => void;
  initialQuery?: string;
  placeholder?: string;
  disabled?: boolean;
  invalid?: boolean;
  id?: string;
}

function usePickerPosition(open: boolean) {
  const picker = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const node = picker.current;
    if (!open || !node) return;
    const viewport = window.visualViewport;
    const container = node.closest(".overflow-y-auto, .overflow-auto");
    const reveal = () => {
      const bottom = viewport ? viewport.offsetTop + viewport.height : window.innerHeight;
      const limit = Math.min(bottom, container?.getBoundingClientRect().bottom ?? bottom);
      if (node.getBoundingClientRect().bottom > limit) node.scrollIntoView?.({ block: "start" });
    };
    reveal();
    viewport?.addEventListener("resize", reveal);
    return () => viewport?.removeEventListener("resize", reveal);
  }, [open]);
  return picker;
}

function StockLabel({ material }: { material: MatchMaterial }) {
  const color = material.on_hand < 0 ? "text-amber-700" : "text-muted-foreground";
  return (
    <span className={`block text-xs ${color}`}>
      {material.unit} · còn {formatQuantity(material.on_hand).replace(/^-/, "−")}
    </span>
  );
}

export default function MaterialSearchPicker({
  materials,
  value,
  newName,
  onPick,
  onCreate,
  onClose,
  initialQuery = "",
  placeholder = "Tìm vật tư",
  disabled = false,
  invalid = false,
  id,
}: MaterialSearchPickerProps) {
  const generatedId = useId();
  const listId = `${generatedId}-materials`;
  const [query, setQuery] = useState(initialQuery);
  const [active, setActive] = useState(0);
  const [open, setOpen] = useState(true);
  const picker = usePickerPosition(open);
  const setInputRef = useCallback((node: HTMLInputElement | null) => {
    node?.focus({ preventScroll: true });
  }, []);

  const filtered = useMemo(() => {
    const matches = searchMaterials(query, materials, 30);
    if (!value || query !== initialQuery) return matches;
    const selected = materials.find((item) => item.id === value);
    if (!selected) return matches;
    return [selected, ...matches.filter((item) => item.id !== value)].slice(0, 30);
  }, [initialQuery, materials, query, value]);
  const exact = useMemo(() => {
    const folded = foldMaterialText(query);
    return (
      folded.length > 0 &&
      materials.some((item) => foldMaterialText(item.name) === folded)
    );
  }, [materials, query]);
  const canCreate = Boolean(onCreate && query.trim().length >= 2 && !exact);
  const optionCount = filtered.length + (canCreate ? 1 : 0);
  const activeIndex = Math.min(active, Math.max(0, optionCount - 1));

  const choose = (index: number) => {
    const item = filtered[index];
    if (item) onPick(item.id);
    else if (canCreate && index === filtered.length)
      onCreate?.({ name: query.trim(), unit: "cái", category_id: null });
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Escape" && !(event.target instanceof HTMLInputElement)) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      setOpen(true);
      const step = event.key === "ArrowDown" ? 1 : -1;
      const next = open ? Math.max(0, Math.min(activeIndex + step, optionCount - 1)) : 0;
      setActive(next);
      document.getElementById(`${listId}-${next}`)?.scrollIntoView?.({ block: "nearest" });
    }
    if (event.key === "Enter" && open) {
      event.preventDefault();
      choose(activeIndex);
    }
    if (event.key === "Escape" && open) {
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
      onClose?.();
    }
  };

  return (
    <div ref={picker} onKeyDown={handleKeyDown} className="space-y-2" data-testid="material-search-picker">
      <div className="relative">
        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
        <Input
          id={id}
          ref={setInputRef}
          role="combobox"
          aria-label={placeholder}
          aria-controls={listId}
          aria-expanded={open}
          aria-autocomplete="list"
          aria-activedescendant={
            open && optionCount > 0 ? `${listId}-${activeIndex}` : undefined
          }
          aria-invalid={invalid}
          autoComplete="off"
          disabled={disabled}
          value={query}
          onFocus={() => setOpen(true)}
          onChange={(event) => {
            setOpen(true);
            setActive(0);
            setQuery(event.target.value);
          }}
          className="min-h-11 pl-9"
        />
      </div>
      {open && (
        <div
          id={listId}
          role="listbox"
          aria-label="Danh mục vật tư"
          className="max-h-56 overflow-y-auto rounded-md border bg-background"
        >
          {filtered.map((material, index) => (
            <button
              type="button"
              role="option"
              id={`${listId}-${index}`}
              aria-selected={value === material.id}
              key={material.id}
              disabled={disabled}
              onMouseEnter={() => setActive(index)}
              onClick={() => onPick(material.id)}
              className={`flex min-h-11 w-full items-center gap-3 px-3 py-2 text-left hover:bg-muted ${activeIndex === index ? "bg-muted/70" : ""}`}
            >
              <span className="min-w-0 flex-1">
                <span className="block truncate font-medium">
                  {material.name}
                </span>
                <StockLabel material={material} />
              </span>
              {value === material.id && (
                <Check className="h-4 w-4 text-primary" aria-label="Đã chọn" />
              )}
            </button>
          ))}
          {canCreate && (
            <Button
              type="button"
              role="option"
              id={`${listId}-${filtered.length}`}
              aria-selected={false}
              variant="ghost"
              className={`h-11 w-full justify-start gap-2 rounded-none border-t px-3 ${activeIndex === filtered.length ? "bg-muted/70" : ""}`}
              disabled={disabled}
              onMouseEnter={() => setActive(filtered.length)}
              onClick={() => choose(filtered.length)}
            >
              <Plus className="h-4 w-4" /> Tạo món mới “{query.trim()}”
            </Button>
          )}
          {filtered.length === 0 && !canCreate && (
            <p className="px-3 py-4 text-sm text-muted-foreground">
              Chưa tìm thấy vật tư.
            </p>
          )}
        </div>
      )}
      {newName && (
        <p className="text-xs text-muted-foreground">Món mới: {newName}</p>
      )}
    </div>
  );
}
