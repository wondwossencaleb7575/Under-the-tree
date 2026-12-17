// Gift form: live box preview and the sign/anonymous switch. The server
// decides anonymity from sender_mode alone; a name typed before switching to
// "anonymous" is not even sent (the field is disabled).
(() => {
  'use strict';
  const form = document.querySelector('form[data-gift-form]');
  if (!form) return;
  const box = document.querySelector('.gift-preview');
  const MAP = { shape: 'shape', wrapping_color: 'color', ribbon: 'ribbon', pattern: 'pattern' };
  form.addEventListener('change', (e) => {
    const el = e.target;
    if (el instanceof HTMLInputElement && el.type === 'radio' && el.checked && MAP[el.name] && box) box.dataset[MAP[el.name]] = el.value;
    if (el instanceof HTMLInputElement && el.name === 'sender_mode') syncSender();
  });

  const nameWrap = form.querySelector('[data-sender-name]');
  const nameInput = form.querySelector('#sender_name');
  const anonNote = form.querySelector('[data-anon-note]');
  const modes = Array.from(form.querySelectorAll('input[name="sender_mode"]'));
  if (modes[0]) { modes[0].required = true; modes[0].dataset.msg = 'Choose whether to sign your gift or send it anonymously.'; }
  if (nameInput) nameInput.dataset.msg = 'Add your name to sign the gift, or choose "Send anonymously".';
  const message = form.querySelector('#message');
  if (message) message.dataset.msg = 'Please write a message to put inside your gift.';

  function syncSender() {
    const mode = (modes.find((m) => m.checked) || {}).value || '';
    const signed = mode === 'signed';
    if (nameWrap) nameWrap.hidden = !signed;
    if (nameInput) { nameInput.disabled = !signed; nameInput.required = signed; }
    if (anonNote) anonNote.hidden = mode !== 'anonymous';
  }
  syncSender();
})();
