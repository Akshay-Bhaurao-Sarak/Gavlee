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
