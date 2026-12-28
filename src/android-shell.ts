/**
 * Lo que la app de Android tiene que resolver por su cuenta dentro del WebView.
 *
 * El desplegable nativo de un <select> se dibuja fuera de la página: en tabletas aparecía pegado
 * arriba, a todo el ancho y en negro, lejos del campo. Aquí se sustituye por una lista propia, junto
 * al campo y con los colores de la app. El <select> sigue siendo el control real (formularios, React
 * y lectores de pantalla): solo cambia cómo se elige.
 */
const GAP = 6;
const MARGIN = 12;

export function isAndroidApp(agent = navigator.userAgent) {
  return /GymPASS-Android\//.test(agent) && /Android \d/.test(agent);
}

/** Debajo del campo si cabe; si no, en el lado con más sitio. Nunca se sale de la pantalla. */
export function placeList(
  field: { top: number; bottom: number; left: number; width: number },
  list: { width: number; height: number },
  screen: { width: number; height: number },
) {
  const below = screen.height - field.bottom - GAP - MARGIN;
  const above = field.top - GAP - MARGIN;
  const down = list.height <= below || below >= above;
  const room = Math.min(Math.max(down ? below : above, 200), screen.height - MARGIN * 2);
  const height = Math.min(list.height, room);
  const width = Math.min(Math.max(list.width, field.width), screen.width - MARGIN * 2);
  const clamp = (value: number, max: number) => Math.max(MARGIN, Math.min(value, max));
  return {
    top: clamp(down ? field.bottom + GAP : field.top - GAP - height, screen.height - MARGIN - height),
    left: clamp(field.left, screen.width - MARGIN - width),
    width,
    maxHeight: room,
  };
}

let closeList: (() => void) | null = null;

function labelOf(select: HTMLSelectElement) {
  return select.getAttribute('aria-label') || select.labels?.[0]?.textContent?.trim() || 'Opciones';
}

function openList(select: HTMLSelectElement) {
  closeList?.();
  const dialog = document.createElement('dialog');
  dialog.className = 'select-list';
  dialog.setAttribute('aria-label', labelOf(select));
  const list = document.createElement('div');
  list.setAttribute('role', 'listbox');
  list.setAttribute('aria-label', labelOf(select));
  dialog.append(list);

  const buttons: HTMLButtonElement[] = [];
  let group: Element | null = null;
  let target: HTMLElement = list;
  for (const option of Array.from(select.options)) {
    if (option.hidden) continue;
    const parent = option.parentElement instanceof HTMLOptGroupElement ? option.parentElement : null;
    if (parent !== group) {
      group = parent;
      target = list;
      if (parent) {
        target = document.createElement('div');
        target.setAttribute('role', 'group');
        target.setAttribute('aria-label', parent.label);
        const title = document.createElement('p');
        title.textContent = parent.label;
        target.append(title);
        list.append(target);
      }
    }
    const button = document.createElement('button');
    button.type = 'button';
    button.setAttribute('role', 'option');
    button.setAttribute('aria-selected', String(option.selected));
    button.disabled = option.disabled || !!parent?.disabled;
    button.textContent = option.label;
    button.onclick = () => {
      close();
      if (option.selected || !select.isConnected) return;
      select.selectedIndex = option.index;
      select.dispatchEvent(new Event('input', { bubbles: true }));
      select.dispatchEvent(new Event('change', { bubbles: true }));
    };
    buttons.push(button);
    target.append(button);
  }

  // El teclado en pantalla se cierra al abrir la lista y la página cambia de alto: se recoloca.
  const place = () => {
    if (!select.isConnected) return close();
    dialog.style.maxHeight = dialog.style.width = '';
    const position = placeList(
      select.getBoundingClientRect(),
      { width: dialog.offsetWidth, height: dialog.offsetHeight },
      { width: document.documentElement.clientWidth, height: window.innerHeight },
    );
    for (const key of ['top', 'left', 'width', 'maxHeight'] as const) dialog.style[key] = position[key] + 'px';
  };
  const scrolled = (event: Event) => {
    if (event.target !== dialog) place();
  };
  function close() {
    if (closeList !== close) return;
    closeList = null;
    window.removeEventListener('resize', place);
    window.removeEventListener('hashchange', close);
    document.removeEventListener('scroll', scrolled, true);
    dialog.close();
    dialog.remove();
    if (select.isConnected) select.focus({ preventScroll: true });
  }
  dialog.addEventListener('cancel', (event) => {
    event.preventDefault();
    close();
  });
  dialog.addEventListener('click', (event) => {
    if (event.target === dialog) close();
  });
  dialog.addEventListener('keydown', (event) => {
    // Escape y las flechas son de la lista: no deben llegar a la ventana que haya debajo.
    event.stopPropagation();
    const usable = buttons.filter((button) => !button.disabled);
    const at = usable.indexOf(document.activeElement as HTMLButtonElement);
    const next = { ArrowDown: at + 1, ArrowUp: Math.max(0, at - 1), Home: 0, End: usable.length - 1 }[event.key];
    if (event.key === 'Escape') close();
    else if (next !== undefined) usable[Math.min(next, usable.length - 1)]?.focus();
    else return;
    event.preventDefault();
  });
  closeList = close;
  document.body.append(dialog);
  dialog.showModal();
  place();
  window.addEventListener('resize', place);
  window.addEventListener('hashchange', close);
  document.addEventListener('scroll', scrolled, true);
  const current = buttons.find((button) => button.getAttribute('aria-selected') === 'true') ?? buttons[0];
  current?.focus({ preventScroll: true });
  current?.scrollIntoView({ block: 'nearest' });
}

/** El botón Atrás cierra primero lo que esté abierto encima de la página. */
function goBack() {
  if (closeList) {
    closeList();
    return true;
  }
  const dialog = Array.from(document.querySelectorAll('[role="dialog"]'))
    .filter((element) => element.getClientRects().length)
    .at(-1);
  const button = dialog?.querySelector<HTMLButtonElement>('.modal-head [aria-label="Cerrar"], .sidebar-close');
  button?.click();
  return !!button;
}

export function installAndroidShell() {
  if (!isAndroidApp()) return;
  const selectOf = (event: Event) => {
    const select = event.target instanceof Element ? event.target.closest('select') : null;
    return select && !select.multiple && select.size < 2 && !select.disabled ? select : null;
  };
  let pressed: HTMLSelectElement | null = null;
  // El navegador abre su desplegable en mousedown, también cuando el toque viene del dedo.
  document.addEventListener(
    'mousedown',
    (event) => {
      pressed = selectOf(event);
      if (!pressed) return;
      event.preventDefault();
      pressed.focus({ preventScroll: true });
    },
    true,
  );
  document.addEventListener(
    'click',
    (event) => {
      const select = selectOf(event);
      // Tocar la etiqueta también genera un clic en el campo, pero solo debe enfocarlo.
      if (select && select === pressed) openList(select);
      pressed = null;
    },
    true,
  );
  document.addEventListener(
    'keydown',
    (event) => {
      const select = selectOf(event);
      if (!select || !['Enter', ' ', 'ArrowDown', 'ArrowUp'].includes(event.key)) return;
      event.preventDefault();
      event.stopPropagation();
      openList(select);
    },
    true,
  );
  (window as unknown as { __gympassBack: () => boolean }).__gympassBack = goBack;
}
