import { BarChart3, Home, MoreHorizontal, ScanLine, Settings, ShoppingCart, Users } from './icons';
import type { Section, SectionId } from './navigation';

const icons: Record<SectionId, typeof Home> = {
  dashboard: Home,
  access: ScanLine,
  people: Users,
  pos: ShoppingCart,
  reports: BarChart3,
  settings: Settings,
};
/** La barra es estrecha: aquí la etiqueta va en una palabra para que no se parta en dos líneas. */
const shortLabels: Partial<Record<SectionId, string>> = { pos: 'Caja', settings: 'Ajustes' };
export default function MobileNavigation({
  sections,
  current,
  more,
  onMore,
}: {
  sections: readonly Section[];
  current: SectionId;
  more: boolean;
  onMore: () => void;
}) {
  return (
    // Van todas las secciones: el riel vertical las muestra enteras y la barra del teléfono, que no
    // tiene ancho para tantas, deja a la vista las primeras y el resto quedan en «Más» (shared-ui.css).
    <nav className="mobile-navigation" aria-label="Navegación rápida">
      {sections.map((section) => {
        const Icon = icons[section.id];
        return (
          <a
            key={section.id}
            href={section.href}
            aria-current={current === section.id && !more ? 'page' : undefined}
            aria-label={section.label}
          >
            <Icon size={22} aria-hidden="true" />
            <span>{shortLabels[section.id] ?? section.label}</span>
          </a>
        );
      })}
      <button type="button" aria-expanded={more} aria-controls="main-navigation" onClick={onMore} className={more ? 'active' : ''}>
        <MoreHorizontal size={22} aria-hidden="true" />
        <span>Más</span>
      </button>
    </nav>
  );
}
