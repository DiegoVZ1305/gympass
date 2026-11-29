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

const modal = document.querySelector('#demo-modal');
const openModal = () => { modal.classList.add('visible'); modal.setAttribute('aria-hidden', 'false'); document.body.classList.add('locked'); modal.querySelector('.contact')?.focus(); };
const closeModal = () => { modal.classList.remove('visible'); modal.setAttribute('aria-hidden', 'true'); document.body.classList.remove('locked'); };
document.querySelectorAll('[data-open-modal]').forEach(button => button.addEventListener('click', event => { if (button.tagName === 'A') event.preventDefault(); openModal(); }));
document.querySelectorAll('[data-close-modal]').forEach(button => button.addEventListener('click', closeModal));
modal.addEventListener('click', event => { if (event.target === modal) closeModal(); });
document.addEventListener('keydown', event => { if (event.key === 'Escape' && modal.classList.contains('visible')) closeModal(); });

document.querySelectorAll('.faq-question').forEach(button => button.addEventListener('click', () => button.parentElement.classList.toggle('open')));
const observer = new IntersectionObserver(entries => entries.forEach(entry => { if (entry.isIntersecting) { entry.target.classList.add('shown'); observer.unobserve(entry.target); } }), { threshold: .12 });
document.querySelectorAll('.reveal:not(.shown)').forEach(element => observer.observe(element));
