// A small, dismissible notice shown on the live demo.
export function showDemoBanner(): void {
  const bar = document.createElement('div');
  bar.setAttribute('role', 'note');
  Object.assign(bar.style, {
    position: 'fixed',
    left: '50%',
    bottom: '14px',
    transform: 'translateX(-50%)',
    zIndex: '1000',
    display: 'flex',
    alignItems: 'center',
    gap: '12px',
    maxWidth: 'calc(100vw - 28px)',
    padding: '8px 8px 8px 16px',
    borderRadius: '999px',
    background: '#111827',
    color: '#f9fafb',
    font: '12px/1.4 system-ui, -apple-system, "Segoe UI", sans-serif',
    boxShadow: '0 10px 30px rgba(15, 23, 42, 0.18)',
  });

  const text = document.createElement('span');
  text.textContent =
    'Live demo with three simulated journeys in Dublin. Anything you record stays in this tab.';

  const close = document.createElement('button');
  close.type = 'button';
  close.textContent = '×';
  close.setAttribute('aria-label', 'Dismiss');
  Object.assign(close.style, {
    border: 'none',
    borderRadius: '999px',
    width: '24px',
    height: '24px',
    flex: 'none',
    cursor: 'pointer',
    background: '#374151',
    color: '#f9fafb',
    fontSize: '15px',
    lineHeight: '1',
  });
  close.addEventListener('click', () => bar.remove());

  bar.append(text, close);
  document.body.appendChild(bar);
}
