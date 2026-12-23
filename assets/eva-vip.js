const STATE_KEY = 'eva-vip';
const SUBMITTED_KEY = 'eva-vip-submitted';
const DAY_MS = 24 * 60 * 60 * 1000;

/** @returns {{ state: string, at: number } | null} */
function readState() {
  try {
    return JSON.parse(window.localStorage.getItem(STATE_KEY) ?? 'null');
  } catch {
    return null;
  }
}

/** @param {'joined' | 'dismissed' | 'teaser-hidden'} state */
function writeState(state) {
  try {
    window.localStorage.setItem(STATE_KEY, JSON.stringify({ state, at: Date.now() }));
  } catch {
    // Storage can be blocked (private mode); the pop-up then simply shows again next visit.
  }
}

/** @type {{ hash: string, stored: string | null } | undefined} */
let submission;

/**
 * Which form sent the visitor back to this page, read once per page load. Shopify returns a
 * customer form to the page at the sending form's #id; the session note set on submit covers a
 * return without it (Shopify's spam challenge can drop it).
 */
function getSubmission() {
  if (submission) return submission;

  let stored = null;
  try {
    stored = window.sessionStorage.getItem(SUBMITTED_KEY);
    window.sessionStorage.removeItem(SUBMITTED_KEY);
  } catch {
    // Ignore blocked storage.
  }

  let hash = '';
  try {
    hash = decodeURIComponent(window.location.hash.slice(1));
  } catch {
    // A malformed hash isn't a form id.
  }

  submission = { hash, stored };
  return submission;
}

/**
 * Shopify reports a sign-up (or its error) to every customer form on the page: the footer
 * newsletter and the VIP form share it. True when this form is the one that was sent.
 * @param {string} formId
 */
function sentBy(formId) {
  const { hash, stored } = getSubmission();
  if (hash && document.getElementById(hash) instanceof HTMLFormElement) return hash === formId;
  if (stored) return stored === formId;
  // Nothing says which form it was: assume this one, so a VIP sign-up never loses its code.
  return true;
}

/** The Shopify customer event a VIP sign-up publishes, for a Customer events pixel to pass to Meta. */
const LEAD_EVENT = 'eva_vip_lead';

let leadTracked = false;

/**
 * Reports a VIP sign-up to the Meta Pixel as a Lead, once per page load. Runs when the page comes
 * back from Shopify showing the code; the code view then drops ?customer_posted=true, so a refresh
 * doesn't count the sign-up again.
 *
 * A pixel loaded on the page itself gets the Lead straight away. The Facebook & Instagram app and
 * custom pixels run in Shopify's sandbox, out of the theme's reach, so otherwise the sign-up goes
 * out as the customer event `eva_vip_lead`; a custom pixel in Settings > Customer events subscribes
 * to it and sends Meta the Lead.
 * @param {string} source
 */
function trackLead(source) {
  if (leadTracked || window.Shopify?.designMode) return;
  leadTracked = true;

  const params = { content_name: 'Eva VIP', content_category: source || 'eva-vip' };
  // Lets Meta drop a copy of this Lead sent another way (a second pixel or the Conversions API).
  const eventId = `eva-vip-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;

  if (typeof window.fbq === 'function') {
    window.fbq('track', 'Lead', params, { eventID: eventId });
    return;
  }
  publishEvent(LEAD_EVENT, { ...params, event_id: eventId });
}

/**
 * Publishes a custom customer event to the shop's web pixels. Shopify's pixel manager comes with
 * content_for_header and may still be starting up, so this waits up to five seconds for it.
 * @param {string} name
 * @param {Record<string, unknown>} data
 * @param {number} [tries]
 */
function publishEvent(name, data, tries = 0) {
  const analytics = window.Shopify?.analytics;
  if (typeof analytics?.publish === 'function') {
    analytics.publish(name, data);
  } else if (tries < 20) {
    window.setTimeout(() => publishEvent(name, data, tries + 1), 250);
  }
}

/**
 * <eva-vip-signup> — the VIP form and unlocked code (snippets/eva-vip-form.liquid), on the Eva VIP
 * page and in the pop-up.
 *
 * After a sign-up from this form it reports a Lead to the Meta Pixel, saves the code to the bag
 * through Shopify's discount link, so it applies at checkout, and offers to copy it. A sign-up from
 * another form on the page puts the sign-up view back.
 */
class EvaVipSignup extends HTMLElement {
  get #form() {
    return this.closest('form');
  }

  get #code() {
    return this.dataset.code ?? '';
  }

  connectedCallback() {
    this.addEventListener('click', this.#onClick);
    this.#form?.addEventListener('submit', this.#onSubmit);

    if (this.hasAttribute('data-preview')) return;

    const mine = this.#form ? sentBy(this.#form.id) : false;

    if (this.dataset.view === 'code') {
      if (mine) {
        this.#joined();
      } else {
        this.#showForm();
      }
    } else if (this.hasAttribute('data-error') && !mine) {
      this.#clearError();
    }
  }

  disconnectedCallback() {
    this.removeEventListener('click', this.#onClick);
    this.#form?.removeEventListener('submit', this.#onSubmit);
  }

  #onSubmit = () => {
    try {
      if (this.#form) window.sessionStorage.setItem(SUBMITTED_KEY, this.#form.id);
    } catch {
      // Ignore blocked storage.
    }
  };

  /** @param {MouseEvent} event */
  #onClick = (event) => {
    const copy = event.target instanceof Element ? event.target.closest('[data-vip-copy]') : null;
    if (copy instanceof HTMLElement) this.#copy(copy);
  };

  #joined() {
    writeState('joined');
    this.#labelDialog('code');
    this.#cleanUrl();
    trackLead(this.dataset.source ?? '');
    this.#applyDiscount();
  }

  #showForm() {
    this.dataset.view = 'form';
    this.querySelector('[data-vip-view="code"]')?.remove();
    delete this.dataset.code;
    this.#labelDialog('form');
  }

  #clearError() {
    this.querySelector('.eva-vip__error')?.remove();
    const input = this.querySelector('input[type="email"]');
    input?.removeAttribute('aria-invalid');
    input?.removeAttribute('aria-describedby');
    this.removeAttribute('data-error');
  }

  /**
   * In the pop-up, names the dialog after the heading in view.
   * @param {'form' | 'code'} view
   */
  #labelDialog(view) {
    const dialog = this.closest('dialog');
    const heading = this.querySelector(`[data-vip-view="${view}"] [data-vip-heading]`);
    if (dialog && heading?.id) dialog.setAttribute('aria-labelledby', heading.id);
  }

  /** Drops Shopify's ?customer_posted=true and the form's #id, so a refresh or a shared link starts over. */
  #cleanUrl() {
    const url = new URL(window.location.href);
    url.searchParams.delete('customer_posted');
    if (this.#form && url.hash === `#${this.#form.id}`) url.hash = '';
    if (url.href !== window.location.href) window.history.replaceState(window.history.state, '', url);
  }

  /**
   * Saves the code to the bag with Shopify's discount link (it then applies at checkout, also to
   * launch styles added later) and answers with the cart, so the cart drawer can update.
   */
  async #applyDiscount() {
    const code = this.#code;
    if (!code) return;

    const root = (this.dataset.root ?? '/').replace(/\/$/, '');
    const url = `${root}/discount/${encodeURIComponent(code)}?redirect=${encodeURIComponent(`${root}/cart.js`)}`;
    try {
      const response = await fetch(url, { credentials: 'same-origin', headers: { Accept: 'application/json' } });
      if (!response.ok) return;

      const saved = this.querySelector('[data-vip-saved]');
      if (saved instanceof HTMLElement) {
        saved.hidden = false;
        this.#announce(saved.textContent?.trim() ?? '');
      }

      const cart = await response.json();
      /** @type {{ code: string }[]} */
      const codes = cart.discount_codes ?? [];
      if (!codes.length) return;

      const { CartDiscountUpdateEvent } = await import('@shopify/events');
      const deferred = CartDiscountUpdateEvent.createPromise();
      this.dispatchEvent(
        new CartDiscountUpdateEvent({ discountCodes: codes.map(({ code }) => ({ code })), promise: deferred.promise })
      );
      deferred.resolve({ cart: CartDiscountUpdateEvent.createCartFromAjaxResponse(cart) });
    } catch {
      // The code is still shown, and the shop button applies it on the way.
    }
  }

  /** @param {HTMLElement} button */
  async #copy(button) {
    try {
      await navigator.clipboard.writeText(this.#code);
      const label = button.dataset.labelCopied;
      if (label) {
        button.textContent = label;
        this.#announce(label);
      }
    } catch {
      // Clipboard can be unavailable; the code stays visible to copy by hand.
    }
  }

  /** @param {string} message */
  #announce(message) {
    const status = this.querySelector('[data-vip-status]');
    if (status && message) status.textContent = message;
  }
}

/**
 * <eva-vip-popup> — the VIP pop-up (sections/eva-vip-popup.liquid).
 *
 * Opens once after a delay. Closing it leaves a small corner tab and asks again after the set
 * number of days; signing up never asks again on this device. After a sign-up from the pop-up it
 * opens straight away with the code.
 */
class EvaVipPopup extends HTMLElement {
  /** @type {number | undefined} */
  #timer;

  get #dialog() {
    return /** @type {HTMLElement & { showDialog?: () => void, closeDialog?: () => void } | null} */ (
      this.querySelector('dialog-component')
    );
  }

  connectedCallback() {
    this.addEventListener('click', this.#onClick);
    this.#dialog?.addEventListener('dialog:close', this.#onClose);
    document.addEventListener('shopify:section:select', this.#onEditorSelect);
    document.addEventListener('shopify:section:load', this.#onEditorSelect);
    document.addEventListener('shopify:section:deselect', this.#onEditorDeselect);

    if (this.hasAttribute('data-design-mode')) {
      this.#showTeaser();
      return;
    }

    // Back from signing up here, or from an error to fix: open with the result.
    const form = this.querySelector('form');
    const signup = this.querySelector('eva-vip-signup');
    if (form && signup && sentBy(form.id)) {
      if (signup.getAttribute('data-view') === 'code' || signup.hasAttribute('data-error')) {
        this.#open();
        return;
      }
    }

    const saved = readState();
    if (saved?.state === 'joined') return;

    const fresh = saved && Date.now() - saved.at < Number(this.dataset.dismissDays || 7) * DAY_MS;
    if (saved?.state === 'teaser-hidden' && fresh) return;
    if (saved?.state === 'dismissed' && fresh) {
      this.#showTeaser();
      return;
    }

    const onPhone = window.matchMedia('(max-width: 749px)').matches;
    if (onPhone && !this.hasAttribute('data-auto-open-mobile')) {
      this.#showTeaser();
      return;
    }

    this.#timer = window.setTimeout(() => this.#autoOpen(), Number(this.dataset.delay || 6) * 1000);
  }

  disconnectedCallback() {
    this.removeEventListener('click', this.#onClick);
    this.#dialog?.removeEventListener('dialog:close', this.#onClose);
    document.removeEventListener('shopify:section:select', this.#onEditorSelect);
    document.removeEventListener('shopify:section:load', this.#onEditorSelect);
    document.removeEventListener('shopify:section:deselect', this.#onEditorDeselect);
    window.clearTimeout(this.#timer);
  }

  #autoOpen() {
    // Never on top of the cart, search or another dialog, and never in a background tab.
    if (document.visibilityState !== 'visible' || document.querySelector('dialog[open]')) {
      window.clearTimeout(this.#timer);
      this.#timer = window.setTimeout(() => this.#autoOpen(), 5000);
      return;
    }
    this.#open();
  }

  #open() {
    window.clearTimeout(this.#timer);
    this.#hideTeaser();
    customElements.whenDefined('dialog-component').then(() => this.#dialog?.showDialog?.());
  }

  #showTeaser() {
    const teaser = this.querySelector('[data-vip-teaser]');
    if (teaser instanceof HTMLElement && this.hasAttribute('data-teaser')) teaser.hidden = false;
  }

  #hideTeaser() {
    const teaser = this.querySelector('[data-vip-teaser]');
    if (teaser instanceof HTMLElement) teaser.hidden = true;
  }

  #onClose = () => {
    if (this.hasAttribute('data-design-mode')) {
      this.#showTeaser();
      return;
    }
    if (readState()?.state === 'joined') return;
    writeState('dismissed');
    this.#showTeaser();
  };

  /** @param {MouseEvent} event */
  #onClick = (event) => {
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;

    if (target.closest('[data-vip-open]')) {
      this.#open();
    } else if (target.closest('[data-vip-hide-teaser]')) {
      writeState('teaser-hidden');
      this.#hideTeaser();
    }
  };

  /** Theme editor: selecting the section, or changing its settings, opens the pop-up to edit. */
  #onEditorSelect = (/** @type {Event} */ event) => {
    if (event.target instanceof Node && event.target.contains(this)) this.#open();
  };

  #onEditorDeselect = (/** @type {Event} */ event) => {
    if (event.target instanceof Node && event.target.contains(this)) this.#dialog?.closeDialog?.();
  };
}

/**
 * <eva-vip-sticky> — the landing page's sign-up bar on phones (sections/eva-vip-signup.liquid).
 *
 * Shows once the form has scrolled up out of view, hides again over the footer (so it never covers
 * it) and after signing up. Tapping it goes back to the form with the email field ready.
 */
class EvaVipSticky extends HTMLElement {
  /** @type {IntersectionObserver | null} */
  #observer = null;

  #pastForm = false;
  #atFooter = false;

  get #target() {
    return document.getElementById(this.dataset.target ?? '');
  }

  connectedCallback() {
    const target = this.#target;
    const form = target?.querySelector('form');
    if (!target || !form) return;

    this.addEventListener('click', this.#onClick);

    const footer = document.querySelector('footer');
    this.#observer = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (entry.target === form) {
          this.#pastForm = !entry.isIntersecting && entry.boundingClientRect.top < 0;
        } else {
          this.#atFooter = entry.isIntersecting;
        }
      }
      this.#update();
    });
    this.#observer.observe(form);
    if (footer) this.#observer.observe(footer);
  }

  disconnectedCallback() {
    this.removeEventListener('click', this.#onClick);
    this.#observer?.disconnect();
    this.#observer = null;
  }

  #update() {
    const joined = this.#target?.querySelector('eva-vip-signup')?.getAttribute('data-view') === 'code';
    this.hidden = joined || !this.#pastForm || this.#atFooter;
  }

  /** @param {MouseEvent} event */
  #onClick = (event) => {
    const target = this.#target;
    if (!target || !(event.target instanceof Element) || !event.target.closest('a')) return;

    event.preventDefault();
    const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    target.scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'start' });
    const input = target.querySelector('input[type="email"]');
    if (input instanceof HTMLInputElement) input.focus({ preventScroll: true });
  };
}

if (!customElements.get('eva-vip-signup')) customElements.define('eva-vip-signup', EvaVipSignup);
if (!customElements.get('eva-vip-sticky')) customElements.define('eva-vip-sticky', EvaVipSticky);
if (!customElements.get('eva-vip-popup')) customElements.define('eva-vip-popup', EvaVipPopup);
