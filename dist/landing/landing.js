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
// Entra y sale con una curva suave para que ninguna palabra parpadee al cambiar.
const asomar = t => (t <= 0 || t >= 1 ? 0 : Math.sin(Math.PI * t) ** 0.7);

const PASO = 0.135;
const DURACION = 0.14;
const ENUNCIADO_INICIO = 0.6;
const ENUNCIADO_TRAMO = 0.16;

const pintarHero = () => {
  const recorrido = track.offsetHeight - innerHeight;
  const avance = recorrido > 0 ? limitar((-track.getBoundingClientRect().top) / recorrido) : 1;

  palabras.forEach((palabra, indice) => {
    // La primera palabra arranca ya entrada para que la portada nunca se vea vacía.
    const inicio = -0.06 + indice * PASO;
    const t = (avance - inicio) / DURACION;
    const opacidad = asomar(t);
    palabra.style.opacity = String(opacidad);
    palabra.style.visibility = opacidad < 0.01 ? 'hidden' : 'visible';
    palabra.style.transform = `translateY(${(0.5 - limitar(t)) * 56}px) scale(${0.96 + opacidad * 0.04})`;
  });

  telon.style.opacity = String(limitar((avance - 0.5) / 0.14) * 0.94);

  const aparicion = limitar((avance - ENUNCIADO_INICIO) / ENUNCIADO_TRAMO);
  enunciado.style.opacity = String(aparicion);
  enunciado.style.transform = `scale(${0.97 + aparicion * 0.03})`;
  // Los botones solo se pueden pulsar cuando el enunciado ya está visible.
  enunciado.style.pointerEvents = aparicion > 0.6 ? 'auto' : 'none';

  indicador.style.opacity = String(1 - limitar(avance / 0.06));
};

const aplicarModoHero = () => {
  if (sinMovimiento.matches) {
    document.documentElement.classList.remove('con-track');
    for (const elemento of [...palabras, enunciado, telon, indicador]) elemento.removeAttribute('style');
    return;
  }
  document.documentElement.classList.add('con-track');
  pintarHero();
};

if (track && enunciado) {
  let pendiente = false;
  addEventListener('scroll', () => {
    if (sinMovimiento.matches || pendiente) return;
    pendiente = true;
    requestAnimationFrame(() => { pendiente = false; pintarHero(); });
  }, { passive: true });
  addEventListener('resize', aplicarModoHero, { passive: true });
  sinMovimiento.addEventListener('change', aplicarModoHero);
  aplicarModoHero();
}

// ---- Frentes de la plataforma --------------------------------------------
const frentes = [...document.querySelectorAll('.frente-row')];
const mostrarFrente = elegido => {
  frentes.forEach(frente => {
    const activo = frente === elegido;
    frente.setAttribute('aria-selected', String(activo));
    document.querySelector('#' + frente.getAttribute('aria-controls')).hidden = !activo;
  });
};
frentes.forEach((frente, indice) => {
  frente.addEventListener('click', () => mostrarFrente(frente));
  // Con el teclado la lista se recorre con las flechas, como pide el patrón de pestañas.
  frente.addEventListener('keydown', evento => {
    const salto = evento.key === 'ArrowDown' || evento.key === 'ArrowRight' ? 1
      : evento.key === 'ArrowUp' || evento.key === 'ArrowLeft' ? -1 : 0;
    if (!salto) return;
    evento.preventDefault();
    const siguiente = frentes[(indice + salto + frentes.length) % frentes.length];
    siguiente.focus();
    mostrarFrente(siguiente);
  });
});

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
