const demo = document.querySelector('#demo');
const plan = document.querySelector('#demo-plan');
const formulario = document.querySelector('#demo-form');
const estado = document.querySelector('#demo-estado');
const listo = document.querySelector('#demo-listo');

formulario.addEventListener('submit', async evento => {
  evento.preventDefault();
  if (!formulario.checkValidity()) {
    estado.textContent = 'Completa tu nombre, gimnasio y teléfono.';
    formulario.querySelector(':invalid').focus();
    return;
  }
  const enviar = formulario.querySelector('[type=submit]');
  enviar.disabled = true;
  estado.textContent = 'Enviando…';
  try {
    const respuesta = await fetch('/api/contact', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'GymPASS' },
      body: JSON.stringify(Object.fromEntries(new FormData(formulario))),
    });
    const datos = await respuesta.json().catch(() => ({}));
    if (!respuesta.ok) throw new Error(datos.error);
    formulario.reset();
    formulario.hidden = true;
    listo.hidden = false;
  } catch (error) {
    estado.textContent = (!(error instanceof TypeError) && error.message) || 'No se pudo enviar. Escríbenos a info@gympass.site.';
  } finally {
    enviar.disabled = false;
  }
});
document.querySelectorAll('[data-open-modal]').forEach(control => control.addEventListener('click', evento => {
  evento.preventDefault();
  plan.hidden = !control.dataset.plan;
  plan.textContent = control.dataset.plan || '';
  formulario.hidden = false;
  listo.hidden = true;
  estado.textContent = '';
  formulario.elements.plan.value = control.dataset.plan || '';
  // El mensaje sugerido del plan se reemplaza entre planes, pero no pisa lo que ya escribieron.
  const sugerido = control.dataset.mensaje || '';
  const escrito = formulario.elements.mensaje.value;
  if (!escrito || escrito === formulario.dataset.sugerido) formulario.elements.mensaje.value = sugerido;
  formulario.dataset.sugerido = sugerido;
  demo.showModal();
}));
demo.addEventListener('click', e => { if (e.target === demo) demo.close(); });

// Animaciones ligadas al desplazamiento. Sin JS o con movimiento reducido todo queda visible.
const quieto = matchMedia('(prefers-reduced-motion: reduce)').matches;
const cabecera = document.querySelector('#cabecera');
const portada = document.querySelector('.portada');
const palabras = [...document.querySelectorAll('.palabras li')];
const titular = document.querySelector('.titular');
const manifiesto = document.querySelector('.manifiesto');
const parrafo = manifiesto.querySelector('p');
const recorrido = document.querySelector('.recorrido');
const escenas = [...recorrido.querySelectorAll('.escena')];
const pantallas = [...recorrido.querySelectorAll('.pantallas img')];

parrafo.replaceChildren(...parrafo.textContent.trim().split(/\s+/).map(texto => {
  const s = document.createElement('span');
  s.textContent = texto;
  return s;
}));

const limitar = v => Math.min(1, Math.max(0, v));
const avance = e => limitar(-e.getBoundingClientRect().top / (e.offsetHeight - innerHeight || 1));

let pendiente = false;
const pintar = () => {
  pendiente = false;
  cabecera.classList.toggle('solida', scrollY > 24);
  if (quieto) return;
  const p = avance(portada);
  const sale = limitar(p / 0.14);
  portada.style.setProperty('--zoom', limitar(p / 0.5));
  portada.style.setProperty('--sale', sale);
  titular.style.visibility = sale === 1 ? 'hidden' : '';
  palabras.forEach((li, i) => {
    const t = (p - 0.14 - i * 0.215) / 0.215;
    const ultima = i === palabras.length - 1;
    const o = t <= 0 ? 0 : limitar(Math.min(t / 0.25, ultima ? 1 : (1 - t) / 0.25));
    li.style.opacity = o;
    li.style.transform = `translateY(${(1 - o) * (t < 0.5 ? 40 : -40)}px)`;
  });
  const leidas = Math.round(limitar(avance(manifiesto) / 0.85) * parrafo.children.length);
  [...parrafo.children].forEach((s, i) => s.classList.toggle('vista', i < leidas));
  const actual = Math.min(escenas.length - 1, Math.floor(avance(recorrido) * escenas.length));
  [escenas, pantallas].forEach(lista => lista.forEach((e, i) => e.classList.toggle('activa', i === actual)));
};
const pedir = () => {
  if (!pendiente) { pendiente = true; requestAnimationFrame(pintar); }
};
addEventListener('scroll', pedir, { passive: true });
addEventListener('resize', pedir);
pintar();

if (!quieto && 'IntersectionObserver' in window) {
  const ver = new IntersectionObserver(lista => lista.forEach(e => {
    if (e.isIntersecting) { e.target.classList.add('visto'); ver.unobserve(e.target); }
  }), { threshold: 0.15 });
  document.querySelectorAll('.bloque h2, .telefono, .plan, blockquote, .panel').forEach(e => {
    e.classList.add('entra');
    ver.observe(e);
  });
}

// Preguntas frecuentes: una sola abierta a la vez, con altura animada.
const preguntas = [...document.querySelectorAll('#faq details')];
const animaciones = new Map();
const mover = (caja, abrir) => {
  if (quieto || !caja.animate) {
    caja.open = abrir;
    return;
  }
  const titulo = caja.querySelector('summary');
  const desde = caja.offsetHeight;
  animaciones.get(caja)?.cancel();
  caja.open = true;
  caja.classList.toggle('cerrando', !abrir);
  const hasta = abrir ? caja.offsetHeight : titulo.offsetHeight + (caja.offsetHeight - caja.clientHeight);
  const animacion = caja.animate({ height: [`${desde}px`, `${hasta}px`] }, { duration: 380, easing: 'cubic-bezier(.16,1,.3,1)' });
  animaciones.set(caja, animacion);
  animacion.onfinish = () => {
    caja.open = abrir;
    caja.classList.remove('cerrando');
  };
};
preguntas.forEach(caja => caja.querySelector('summary').addEventListener('click', evento => {
  evento.preventDefault();
  const abrir = !caja.open || caja.classList.contains('cerrando');
  if (abrir) preguntas.filter(otra => otra !== caja && otra.open).forEach(otra => mover(otra, false));
  mover(caja, abrir);
}));

// La credencial se inclina siguiendo el cursor.
const credencial = document.querySelector('.credencial');
if (!quieto && matchMedia('(hover: hover)').matches) {
  credencial.addEventListener('pointermove', e => {
    const r = credencial.getBoundingClientRect();
    credencial.style.setProperty('--ry', `${((e.clientX - r.left) / r.width - 0.5) * 18}deg`);
    credencial.style.setProperty('--rx', `${(0.5 - (e.clientY - r.top) / r.height) * 14}deg`);
  });
  credencial.addEventListener('pointerleave', () => credencial.removeAttribute('style'));
}
