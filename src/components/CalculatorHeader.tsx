import { Import, LoaderCircle, type LucideIcon } from "lucide-react";

interface CalculatorHeaderProps {
  title: string;
  scope: string;
  label: string;
  panelId: string;
  tabs: { id: string; title: string; icon: LucideIcon; subtitle?: string }[];
  active: number;
  onSelect: (index: number) => void;
  reading: boolean;
  onRead: () => void;
}

export function CalculatorHeader({
  title,
  scope,
  label,
  panelId,
  tabs,
  active,
  onSelect,
  reading,
  onRead,
}: CalculatorHeaderProps) {
  return (
    <>
      <div className="calculation-heading">
        <div>
          <h1>{title}</h1>
          <span>{scope}</span>
        </div>
        <button className="secondary small" onClick={onRead} disabled={reading}>
          {reading ? (
            <LoaderCircle size={15} className="spin" />
          ) : (
            <Import size={15} />
          )}
          读取当前方案
        </button>
      </div>
      <div
        className="calculation-tabs"
        role="tablist"
        aria-label={label}
        onKeyDown={(event) => {
          const count = tabs.length;
          let next: number;
          switch (event.key) {
            case "ArrowRight":
              next = (active + 1) % count;
              break;
            case "ArrowLeft":
              next = (active + count - 1) % count;
              break;
            case "Home":
              next = 0;
              break;
            case "End":
              next = count - 1;
              break;
            default:
              return;
          }
          event.preventDefault();
          onSelect(next);
          event.currentTarget.querySelectorAll("button")[next].focus();
        }}
      >
        {tabs.map(({ id, title, icon: Icon, subtitle }, index) => (
          <button
            key={id}
            id={id}
            type="button"
            role="tab"
            aria-controls={panelId}
            title={subtitle}
            aria-selected={active === index}
            tabIndex={active === index ? 0 : -1}
            onClick={() => onSelect(index)}
          >
            <Icon size={17} />
            {title}
          </button>
        ))}
      </div>
    </>
  );
}
