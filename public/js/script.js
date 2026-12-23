(() => {
  'use strict'

  const forms = document.querySelectorAll('.needs-validation')

  Array.from(forms).forEach(form => {
    // Keep native validation available if this script fails to load.
    form.noValidate = true
    form.addEventListener('submit', event => {
      // Bootstrap shows the field validation styles after a submit attempt.
      form.classList.add('was-validated')

      if (!form.checkValidity()) {
        event.preventDefault()
        event.stopPropagation()
        form.querySelector(':invalid')?.focus()
      }
    }, false)
  })
})()

;(() => {
  const menu = document.getElementById("accountMenu");
  if (!menu) return;
  for (const event of ["click", "focusin"]) {
    document.addEventListener(event, e => {
      if (!menu.contains(e.target)) menu.open = false;
    });
  }
  document.addEventListener("keydown", e => {
    if (e.key === "Escape" && menu.open) {
      menu.open = false;
      menu.querySelector("summary").focus();
    }
  });
  window.addEventListener("pageshow", e => {
    if (e.persisted) location.reload();
  });

  document.querySelectorAll("[data-reorder]").forEach(button => {
    button.addEventListener("click", async () => {
      button.disabled = true;
      try {
        const response = await fetch("/account/reorder", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ reference: button.dataset.reorder }),
        });
        const items = await response.json();
        if (!response.ok) throw new Error(items.error || "Order unavailable.");
        const cart = JSON.parse(localStorage.getItem(document.body.dataset.cartKey) || "[]");
        for (const item of items) {
          const existing = cart.find(row => row.id === item.id && (row.flavour || "") === item.flavour);
          if (existing) Object.assign(existing, item, { quantity: existing.quantity + item.quantity });
          else cart.push(item);
        }
        if (cart.length > 50 || cart.some(item => item.quantity > 99)) throw new Error("Reduce the quantities in your cart first.");
        localStorage.setItem(document.body.dataset.cartKey, JSON.stringify(cart));
        location.assign("/cart");
      } catch (error) {
        button.nextElementSibling.textContent = error.message;
        button.disabled = false;
      }
    });
  });
})();
