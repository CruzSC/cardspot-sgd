const walkthrough = document.querySelector('#how-it-works');
const preview = walkthrough.querySelector('.walkthrough-demo');
const steps = [...walkthrough.querySelectorAll('[data-story-step]')];
const controls = [...walkthrough.querySelectorAll('[data-story-jump]')];
const compact = matchMedia('(max-width: 760px)');
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
let scheduled = false;

export function updateWalkthrough() {
  if (walkthrough.hidden || scheduled) return;
  scheduled = true;
  requestAnimationFrame(() => {
    scheduled = false;
    if (walkthrough.hidden) return;
    const guide = compact.matches
      ? Math.min(preview.getBoundingClientRect().bottom + 100, innerHeight - 76)
      : innerHeight * .53;
    let current = steps[0];
    for (const step of steps) {
      if (step.getBoundingClientRect().top > guide) break;
      current = step;
    }
    const scene = current.dataset.storyStep;
    if (preview.dataset.scene === scene) return;
    preview.dataset.scene = scene;
    for (const button of controls) {
      if (button.dataset.storyJump === scene) button.setAttribute('aria-current', 'step');
      else button.removeAttribute('aria-current');
    }
  });
}

window.addEventListener('scroll', updateWalkthrough, { passive: true });
window.addEventListener('resize', updateWalkthrough);

for (const button of controls) {
  button.onclick = () => {
    const step = steps.find(section => section.dataset.storyStep === button.dataset.storyJump);
    step.scrollIntoView({ behavior: reducedMotion.matches ? 'auto' : 'smooth', block: 'start' });
  };
}
