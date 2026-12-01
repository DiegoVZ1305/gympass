const header = document.querySelector('#site-header');
const menuToggle = document.querySelector('#menu-toggle');
menuToggle?.addEventListener('click', () => {
  const open = header.classList.toggle('menu-open');
  menuToggle.setAttribute('aria-expanded', String(open));
});
document.querySelectorAll('.nav-menu a').forEach(link => link.addEventListener('click', () => {
  header.classList.remove('menu-open'); menuToggle?.setAttribute('aria-expanded', 'false');
}));

// La cabecera va fija: se opaca en cuanto se deja atrás la parte alta del hero.
const marcarScroll = () => header.classList.toggle('scrolled', window.scrollY > 24);
addEventListener('scroll', marcarScroll, { passive: true });
marcarScroll();

// ---- Hero encadenado al scroll -------------------------------------------
// El recorrido del hero mide varias pantallas: mientras se avanza, las cuatro
// palabras se encadenan, la foto se funde a negro y aparece el enunciado con
// los botones. El CSS solo lo enciende con la clase `con-track`, que se pone
// aquí: sin JS o con movimiento reducido el hero queda en reposo, con el
// enunciado y los botones visibles desde el primer momento.
const track = document.querySelector('#hero-track');
const palabras = [...document.querySelectorAll('.hero-word')];
const enunciado = document.querySelector('#hero-statement');
const telon = document.querySelector('#hero-blackout');
const indicador = document.querySelector('#hero-scroll');
const sinMovimiento = matchMedia('(prefers-reduced-motion: reduce)');

const limitar = valor => Math.min(1, Math.max(0, valor));
const suave = x => x * x * (3 - 2 * x);

// Cuánto ha recorrido una pista anclada, de 0 a 1.
const avanceDe = pista => {
  const recorrido = pista.offsetHeight - innerHeight;
  return recorrido > 0 ? limitar(-pista.getBoundingClientRect().top / recorrido) : 0;
};

// Una banda con entrada, meseta y salida: la palabra termina de entrar, se
// queda quieta un buen rato y solo entonces cede el sitio a la siguiente.
const RAMPA = 0.26;
const banda = (avance, inicio, ancho) => {
  const t = (avance - inicio) / ancho;
  if (t <= 0 || t >= 1) return 0;
  if (t < RAMPA) return suave(t / RAMPA);
  if (t > 1 - RAMPA) return suave((1 - t) / RAMPA);
  return 1;
};

const PASO = 0.165;
const ANCHO = 0.175;
const ENUNCIADO_INICIO = 0.615;
const ENUNCIADO_TRAMO = 0.1;

const pintarHero = () => {
  const avance = avanceDe(track);

  palabras.forEach((palabra, indice) => {
    // La primera palabra arranca ya entrada para que la portada nunca se vea vacía.
    const opacidad = banda(avance, -0.05 + indice * PASO, ANCHO);
    palabra.style.opacity = String(opacidad);
    palabra.style.visibility = opacidad < 0.01 ? 'hidden' : 'visible';
    palabra.style.transform = `translateY(${(1 - opacidad) * 26}px) scale(${0.97 + opacidad * 0.03})`;
  });

  telon.style.opacity = String(limitar((avance - 0.55) / 0.08) * 0.94);

  const aparicion = limitar((avance - ENUNCIADO_INICIO) / ENUNCIADO_TRAMO);
  enunciado.style.opacity = String(aparicion);
  enunciado.style.transform = `scale(${0.97 + aparicion * 0.03})`;
  // Los botones solo se pueden pulsar cuando el enunciado ya está visible.
  enunciado.style.pointerEvents = aparicion > 0.6 ? 'auto' : 'none';

  indicador.style.opacity = String(1 - limitar(avance / 0.06));
};

// ---- Frentes de la plataforma --------------------------------------------
const frentes = [...document.querySelectorAll('.frente-row')];
const mostrarFrente = elegido => {
  frentes.forEach(frente => {
    const activo = frente === elegido;
    frente.setAttribute('aria-selected', String(activo));
    frente.style.setProperty('--paso', activo ? '1' : '0');
    document.querySelector('#' + frente.getAttribute('aria-controls')).hidden = !activo;
  });
};

// ---- Losas ancladas -------------------------------------------------------
// Cada `pin-track` se queda fija mientras su contenido avanza: los frentes van
// cambiando de detalle y las demás secciones van dejando entrar sus partes. El
// anclaje pide pantalla de sobra; por debajo de eso todo fluye y se ve entero.
// Quien decide si una losa se ancla es el CSS, según el sitio que haya en la
// pantalla. Aquí solo se lee esa decisión, y se relee al cambiar el tamaño:
// preguntarla en cada fotograma costaría un recálculo de estilos.
const pistas = [...document.querySelectorAll('.pin-track')];
const revisarAnclajes = () => {
  for (const pista of pistas) {
    const losa = pista.firstElementChild;
    const fija = !sinMovimiento.matches && losa && getComputedStyle(losa).position === 'sticky';
    pista.dataset.anclada = fija ? '1' : '0';
    // En pantalla estrecha el CSS pide enseñar una parte a la vez en vez de
    // irlas sumando: lo dice con la variable `--modo`.
    pista.dataset.unoAUno = getComputedStyle(pista).getPropertyValue('--modo').trim() === 'uno' ? '1' : '0';
  }
};
const estaAnclada = pista => pista.dataset.anclada === '1';
const HASTA = 0.86; // El último paso se queda un rato antes de soltar la losa.

const frenteTocado = (pista, indice) => {
  if (pista.dataset.indice === String(indice)) return;
  pista.dataset.indice = String(indice);
  mostrarFrente(frentes[indice]);
};

// El riel de cada fila enseña cuánto queda del frente que se está leyendo:
// lleno en los ya vistos, vacío en los que faltan.
const pintarRieles = (indice, resto) => {
  frentes.forEach((frente, i) => {
    frente.style.setProperty('--paso', String(i < indice ? 1 : i === indice ? resto : 0));
  });
};

const pintarPistas = () => {
  for (const pista of pistas) {
    const pasos = [...pista.querySelectorAll('[data-paso]')];
    if (!estaAnclada(pista)) {
      for (const paso of pasos) paso.classList.add('activo');
      continue;
    }
    const avance = avanceDe(pista);
    if (pista.dataset.modo === 'cambia') {
      const recorrido = (avance / HASTA) * frentes.length;
      const indice = Math.min(frentes.length - 1, Math.floor(recorrido));
      frenteTocado(pista, indice);
      pintarRieles(indice, limitar(recorrido - indice));
    } else if (pista.dataset.unoAUno === '1') {
      const actual = Math.min(pasos.length - 1, Math.floor((avance / HASTA) * pasos.length));
      pasos.forEach((paso, indice) => paso.classList.toggle('activo', indice === actual));
    } else {
      pasos.forEach((paso, indice) => paso.classList.toggle('activo', avance >= (indice / pasos.length) * HASTA));
    }
  }
};

// Pulsar un frente lleva el scroll a su tramo: así la lista y la página no se
// contradicen mientras la losa está anclada.
const irAlFrente = indice => {
  const pista = document.querySelector('#solucion');
  if (!pista || !estaAnclada(pista)) return mostrarFrente(frentes[indice]);
  const recorrido = pista.offsetHeight - innerHeight;
  scrollTo({ top: pista.offsetTop + recorrido * ((indice + 0.45) / frentes.length) * HASTA, behavior: 'smooth' });
};

frentes.forEach((frente, indice) => {
  frente.addEventListener('click', () => irAlFrente(indice));
  // Con el teclado la lista se recorre con las flechas, como pide el patrón de pestañas.
  frente.addEventListener('keydown', evento => {
    const salto = evento.key === 'ArrowDown' || evento.key === 'ArrowRight' ? 1
      : evento.key === 'ArrowUp' || evento.key === 'ArrowLeft' ? -1 : 0;
    if (!salto) return;
    evento.preventDefault();
    const siguiente = (indice + salto + frentes.length) % frentes.length;
    frentes[siguiente].focus();
    irAlFrente(siguiente);
  });
});

const pintar = () => { pintarHero(); pintarPistas(); };

const aplicarModoHero = () => {
  if (sinMovimiento.matches) {
    document.documentElement.classList.remove('con-track');
    for (const elemento of [...palabras, enunciado, telon, indicador]) elemento.removeAttribute('style');
    revisarAnclajes();
    pintarPistas();
    return;
  }
  document.documentElement.classList.add('con-track');
  revisarAnclajes();
  pintar();
};

if (track && enunciado) {
  let pendiente = false;
  addEventListener('scroll', () => {
    if (sinMovimiento.matches || pendiente) return;
    pendiente = true;
    requestAnimationFrame(() => { pendiente = false; pintar(); });
  }, { passive: true });
  addEventListener('resize', aplicarModoHero, { passive: true });
  sinMovimiento.addEventListener('change', aplicarModoHero);
  aplicarModoHero();
}

// ---- Modal de contacto ----------------------------------------------------
const modal = document.querySelector('#demo-modal');
const modalPlan = modal.querySelector('#modal-plan');
const modalLead = modal.querySelector('#modal-lead');
const LEAD_DEMO = modalLead.textContent;
const MENSAJE_POR_DEFECTO = 'Hola, quiero una demo de GymPASS.';

// El botón que se toca decide con qué mensaje llega el WhatsApp: quien pulsa el
// precio del plan mensual no tiene que explicar de nuevo cuál quiere.
const openModal = (mensaje, plan) => {
  const texto = encodeURIComponent(mensaje || MENSAJE_POR_DEFECTO);
  modal.querySelectorAll('.contact[data-wa]').forEach(contacto => {
    contacto.href = 'https://wa.me/' + contacto.dataset.wa + '?text=' + texto;
  });
  modalPlan.textContent = plan || '';
  modalPlan.hidden = !plan;
  modalLead.textContent = plan ? 'Escríbenos por WhatsApp con el plan ya elegido y lo dejamos activo.' : LEAD_DEMO;
  modal.classList.add('visible');
  modal.setAttribute('aria-hidden', 'false');
  document.body.classList.add('locked');
  modal.querySelector('.contact')?.focus();
};
const closeModal = () => { modal.classList.remove('visible'); modal.setAttribute('aria-hidden', 'true'); document.body.classList.remove('locked'); };
document.querySelectorAll('[data-open-modal]').forEach(button => button.addEventListener('click', event => {
  if (button.tagName === 'A') event.preventDefault();
  openModal(button.dataset.mensaje, button.dataset.plan);
}));
document.querySelectorAll('[data-close-modal]').forEach(button => button.addEventListener('click', closeModal));
modal.addEventListener('click', event => { if (event.target === modal) closeModal(); });
document.addEventListener('keydown', event => { if (event.key === 'Escape' && modal.classList.contains('visible')) closeModal(); });

document.querySelectorAll('.faq-question').forEach(button => button.addEventListener('click', () => {
  const abierto = button.parentElement.classList.toggle('open');
  button.setAttribute('aria-expanded', String(abierto));
}));

const observer = new IntersectionObserver(entries => entries.forEach(entry => { if (entry.isIntersecting) { entry.target.classList.add('shown'); observer.unobserve(entry.target); } }), { threshold: .12 });
document.querySelectorAll('.reveal:not(.shown)').forEach(element => observer.observe(element));
