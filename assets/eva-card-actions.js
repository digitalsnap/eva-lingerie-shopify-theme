/**
 * @typedef {object} CardProduct
 * @property {{ name: string, values: string[] }[]} options
 * @property {{ id: number, options: string[], available: boolean, price: string }[]} variants
 */

/**
 * Decodes HTML entities in server-formatted money strings without executing anything: a <textarea>'s
 * content is never parsed as markup.
 * @param {string} value
 */
function decodeEntities(value) {
  const textarea = document.createElement('textarea');
  textarea.innerHTML = value;
  return textarea.value;
}

/** @param {number | string} variantId */
async function isInCart(variantId) {
  const response = await fetch(`${Theme.routes.cart_url}.js`, { headers: { Accept: 'application/json' } });
  const cart = await response.json();
  /** @type {{ variant_id: number }[]} */
  const items = cart.items ?? [];
  return items.some((item) => String(item.variant_id) === String(variantId));
}

/**
 * <eva-card-picker> — runs the Buy now and Add to cart buttons on product cards
 * (snippets/eva-card-actions.liquid), and owns the drawer where shoppers choose a size and colour.
 * Adding announces Shopify's standard CartLinesUpdateEvent, so the bag count and cart drawer follow.
 * Buy now adds the item, then goes to checkout with everything in the bag.
 */
class EvaCardPicker extends HTMLElement {
  /** @type {CardProduct | null} */
  #product = null;

  #productId = '';

  /** @type {Node[]} */
  #cardPrice = [];

  /** @type {'add' | 'buy'} */
  #action = 'add';

  /** One request at a time, whichever card it came from. */
  #busy = false;

  connectedCallback() {
    document.addEventListener('submit', this.#onCardSubmit);
    window.addEventListener('pageshow', this.#onPageShow);
    this.addEventListener('submit', this.#onPickerSubmit);
    this.addEventListener('change', this.#update);
  }

  disconnectedCallback() {
    document.removeEventListener('submit', this.#onCardSubmit);
    window.removeEventListener('pageshow', this.#onPageShow);
    this.removeEventListener('submit', this.#onPickerSubmit);
    this.removeEventListener('change', this.#update);
  }

  get #drawer() {
    return /** @type {import('@theme/dialog').DialogComponent | null} */ (this.querySelector('dialog-component'));
  }

  /** @returns {(string | undefined)[]} */
  get #selected() {
    return [...this.querySelectorAll('fieldset')].map((fieldset) => {
      const checked = fieldset.querySelector('input:checked');
      return checked instanceof HTMLInputElement ? checked.value : undefined;
    });
  }

  get #variant() {
    const selected = this.#selected;
    return this.#product?.variants.find((item) => item.options.every((value, index) => value === selected[index]));
  }

  /** Coming back from checkout can restore the page exactly as it was left, mid-request. */
  #onPageShow = (/** @type {PageTransitionEvent} */ event) => {
    if (!event.persisted) return;
    this.#busy = false;
    for (const button of document.querySelectorAll('[data-eva-card-form] [aria-busy], [data-picker-submit]')) {
      button.removeAttribute('aria-busy');
    }
  };

  /** @param {SubmitEvent} event */
  #onCardSubmit = (event) => {
    const form = event.target;
    if (!(form instanceof HTMLFormElement) || !form.matches('[data-eva-card-form]')) return;

    const button = event.submitter;
    const action = button?.dataset.action === 'buy' ? 'buy' : 'add';
    const card = form.closest('.eva-card');
    const productId = form.dataset.productId ?? '';

    const idInput = form.querySelector('input[name="id"]');
    if (idInput instanceof HTMLInputElement) {
      event.preventDefault();
      this.#submit({ variantId: idInput.value, productId, action, button, error: card?.querySelector('[data-card-error]') });
      return;
    }

    // No variant list, or the drawer isn't ready: let the form open the product page.
    const data = card?.querySelector('script[data-card-product]')?.textContent;
    const drawer = this.#drawer;
    if (!data || !drawer?.showDialog) return;

    event.preventDefault();
    if (this.#busy) return;
    this.#product = JSON.parse(data);
    this.#productId = productId;
    this.#action = action;
    this.#fill(card, form.dataset.productTitle ?? '');
    drawer.showDialog();
  };

  /** @param {SubmitEvent} event */
  #onPickerSubmit = (event) => {
    event.preventDefault();
    const variant = this.#variant;
    if (!variant?.available) return;
    this.#submit({
      variantId: variant.id,
      productId: this.#productId,
      action: this.#action,
      button: this.querySelector('[data-picker-submit]'),
      error: this.querySelector('[data-picker-error]'),
    });
  };

  /**
   * @param {Element | null} card
   * @param {string} title
   */
  #fill(card, title) {
    const image = this.querySelector('[data-picker-image]');
    const cardImage = card?.querySelector('.eva-card__image');
    if (image instanceof HTMLImageElement) {
      image.hidden = !(cardImage instanceof HTMLImageElement);
      if (cardImage instanceof HTMLImageElement) image.src = cardImage.currentSrc || cardImage.src;
    }

    this.#cardPrice = [...(card?.querySelector('.eva-card__price')?.childNodes ?? [])];
    const titleElement = this.querySelector('[data-picker-title]');
    if (titleElement) titleElement.textContent = title;
    this.#setError(this.querySelector('[data-picker-error]'), '');

    const groups = (this.#product?.options ?? []).map((option, index) => {
      const group = document.createElement('fieldset');
      group.className = 'eva-card-picker__group';
      const legend = document.createElement('legend');
      legend.textContent = option.name;
      const values = document.createElement('div');
      values.className = 'eva-card-picker__values';

      for (const value of option.values) {
        const label = document.createElement('label');
        label.className = 'eva-card-picker__value';
        const input = document.createElement('input');
        input.type = 'radio';
        input.name = `eva-card-option-${index}`;
        input.value = value;
        // The browser asks for any choice still missing, in the shopper's own language.
        input.required = true;
        input.checked = option.values.length === 1;
        const status = document.createElement('span');
        status.className = 'visually-hidden';
        label.append(input, value, status);
        values.append(label);
      }

      group.append(legend, values);
      return group;
    });
    this.querySelector('[data-picker-options]')?.replaceChildren(...groups);
    this.#update();
  }

  /** Marks sold-out values and matches the price and button to the current choice. */
  #update = () => {
    const product = this.#product;
    if (!product) return;
    const selected = this.#selected;

    this.querySelectorAll('fieldset').forEach((fieldset, index) => {
      for (const input of fieldset.querySelectorAll('input')) {
        const available = product.variants.some(
          (item) =>
            item.available &&
            item.options[index] === input.value &&
            item.options.every((value, other) => other === index || !selected[other] || value === selected[other])
        );
        input.closest('label')?.classList.toggle('is-unavailable', !available);
        const status = input.closest('label')?.querySelector('span');
        if (status) status.textContent = available ? '' : `, ${this.dataset.labelValueSoldOut ?? ''}`;
      }
    });

    const variant = this.#variant;
    const complete = selected.every(Boolean);
    // Until a variant is chosen, show the card's own price ("From €45", or sale and regular).
    const price = variant ? [decodeEntities(variant.price)] : this.#cardPrice.map((node) => node.cloneNode(true));
    this.querySelector('[data-picker-price]')?.replaceChildren(...price);

    const button = this.querySelector('[data-picker-submit]');
    if (!(button instanceof HTMLButtonElement)) return;
    button.disabled = complete && !variant?.available;
    let label = this.#action === 'buy' ? this.dataset.labelBuy : this.dataset.labelAdd;
    if (complete && !variant) label = this.dataset.labelUnavailable;
    else if (variant && !variant.available) label = this.dataset.labelSoldOut;
    button.textContent = label ?? '';
  };

  /**
   * @param {object} request
   * @param {number | string} request.variantId
   * @param {string} request.productId
   * @param {'add' | 'buy'} request.action
   * @param {HTMLElement | null} request.button
   * @param {Element | null | undefined} request.error - Where a refusal is explained.
   */
  async #submit({ variantId, productId, action, button, error }) {
    if (this.#busy) return;
    this.#busy = true;
    button?.setAttribute('aria-busy', 'true');
    this.#setError(error, '');

    let leaving = false;
    try {
      leaving = action === 'buy' ? await this.#buy(variantId) : await this.#add(variantId, productId);
    } catch (reason) {
      const message = reason instanceof CartRefusal ? reason.message : '';
      this.#setError(error, message || this.dataset.labelError || '');
    } finally {
      // Stay busy while the next page loads, so a second tap can't add the item twice.
      if (!leaving) {
        this.#busy = false;
        button?.removeAttribute('aria-busy');
      }
    }
  }

  /**
   * @param {number | string} variantId
   * @returns {Promise<boolean>} True when the page is being left.
   */
  async #buy(variantId) {
    // Already in the bag, e.g. after coming back from checkout: don't add a second one.
    if (!(await isInCart(variantId))) await this.#post(variantId);
    window.location.href = `${window.Shopify?.routes?.root ?? '/'}checkout`;
    return true;
  }

  /**
   * @param {number | string} variantId
   * @param {string} productId
   * @returns {Promise<boolean>} True when the page is being left.
   */
  async #add(variantId, productId) {
    const { CartLinesUpdateEvent } = await import('@shopify/events');
    const deferred = CartLinesUpdateEvent.createPromise();
    // The bag count and drawer listen to this promise; a refusal is reported on the button instead.
    deferred.promise.catch(() => {});
    document.dispatchEvent(
      new CartLinesUpdateEvent({
        action: 'add',
        context: 'collection',
        lines: [{ merchandiseId: String(variantId), quantity: 1 }],
        promise: deferred.promise,
      })
    );

    try {
      const result = await this.#post(variantId);
      const cart = await fetch(`${Theme.routes.cart_url}.js`, { headers: { Accept: 'application/json' } }).then(
        (response) => response.json()
      );
      // Close the picker first: the cart drawer opens in the same place.
      await this.#drawer?.closeDialog?.();
      deferred.resolve({
        cart: CartLinesUpdateEvent.createCartFromAjaxResponse(cart),
        detail: {
          items: cart.items,
          sections: result.sections,
          didError: false,
          source: 'eva-card-actions',
          itemCount: 1,
          productId,
        },
      });
    } catch (reason) {
      deferred.reject(reason);
      throw reason;
    }

    // Without a cart drawer (cart type set to "page"), go to the cart like the no-JavaScript form does.
    if (!document.getElementById('eva-cart-drawer')) {
      window.location.href = Theme.routes.cart_url;
      return true;
    }

    const status = this.querySelector('[data-picker-status]');
    if (status) {
      status.textContent = '';
      window.setTimeout(() => (status.textContent = this.dataset.labelAdded ?? ''), 50);
    }
    return false;
  }

  /** @param {number | string} variantId */
  async #post(variantId) {
    const sections = [...document.querySelectorAll('eva-cart[data-section-id]')]
      .map((element) => (element instanceof HTMLElement ? element.dataset.sectionId : undefined))
      .filter(Boolean);
    const response = await fetch(Theme.routes.cart_add_url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({
        items: [{ id: Number(variantId), quantity: 1 }],
        ...(sections.length ? { sections: sections.join(',') } : {}),
      }),
    });
    const result = await response.json();
    if (!response.ok || result.status) throw new CartRefusal(result.description || result.message || '');
    return result;
  }

  /**
   * @param {Element | null | undefined} element
   * @param {string} message
   */
  #setError(element, message) {
    if (!(element instanceof HTMLElement)) return;
    element.textContent = message;
    element.hidden = !message;
  }
}

/** Shopify's own reason for refusing an item (e.g. not enough stock), safe to show the shopper. */
class CartRefusal extends Error {}

if (!customElements.get('eva-card-picker')) customElements.define('eva-card-picker', EvaCardPicker);
