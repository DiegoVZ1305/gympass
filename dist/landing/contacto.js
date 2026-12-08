const formulario = document.querySelector('#demo-form');
const estado = document.querySelector('#demo-estado');
const listo = document.querySelector('#demo-listo');
const etiqueta = document.querySelector('#demo-plan');

// El botón de cada plan lo deja elegido en el formulario.
const planes = {
  mensual: ['Plan mensual · 190 Bs al mes', 'Hola, quiero el plan mensual de GymPASS, de 190 Bs al mes.'],
  anual: ['Plan anual · 1.949 Bs al año', 'Hola, quiero el plan anual de GymPASS, de 1.949 Bs al año.'],
  local: ['Pago único local · 2.500 Bs', 'Hola, quiero la instalación local de GymPASS, de 2.500 Bs en un pago único.'],
};
const elegir = clave => {
  if (!Object.hasOwn(planes, clave)) return;
  const [nombre, mensaje] = planes[clave];
  etiqueta.textContent = nombre;
  etiqueta.hidden = false;
  formulario.hidden = false;
  listo.hidden = true;
  formulario.elements.plan.value = nombre;
  // El mensaje sugerido cambia entre planes, pero no pisa lo que ya escribieron.
  const campo = formulario.elements.mensaje;
  if (!campo.value || campo.value === formulario.dataset.sugerido) campo.value = mensaje;
  formulario.dataset.sugerido = mensaje;
};
document.querySelectorAll('a[data-plan]').forEach(a => a.addEventListener('click', () => elegir(a.dataset.plan)));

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
    formulario.elements.plan.value = '';
    formulario.hidden = true;
    etiqueta.hidden = true;
    listo.hidden = false;
  } catch (error) {
    estado.textContent = (!(error instanceof TypeError) && error.message) || 'No se pudo enviar. Escríbenos a info@gympass.site.';
  } finally {
    enviar.disabled = false;
  }
});
