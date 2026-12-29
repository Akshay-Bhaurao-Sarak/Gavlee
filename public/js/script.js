(() => {
  'use strict'

  const resend = document.querySelector('button[value="resend"][data-wait]')
  if (resend) {
    const available = Date.now() + Number(resend.dataset.wait)
    function countdown() {
      const seconds = Math.ceil((available - Date.now()) / 1000)
      resend.disabled = seconds > 0
      resend.textContent = seconds > 0 ? "Resend in " + seconds + "s" : "Resend code"
      if (seconds > 0) setTimeout(countdown, 1000)
    }
    countdown()
  }
  document.querySelectorAll('.account-page form').forEach(form => {
    const passwords = form.querySelectorAll('input[type="password"]')
    if (!passwords.length) return
    const label = document.createElement('label')
    const toggle = document.createElement('input')
    toggle.type = 'checkbox'
    toggle.addEventListener('change', () => {
      passwords.forEach(field => { field.type = toggle.checked ? 'text' : 'password' })
    })
    label.append(toggle, passwords.length > 1 ? ' Show passwords' : ' Show password')
    passwords[passwords.length - 1].closest('label').after(label)
  })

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
