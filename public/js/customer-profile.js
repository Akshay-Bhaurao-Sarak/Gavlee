(() => {
    const find = selector => document.querySelector(selector);
    const dialog = find("#photoDialog");
    function panel(id) {
        for (const item of dialog.querySelectorAll("#photoChoices, #photoPreview, #photoUpload"))
            item.hidden = item.id !== id;
    }
    find("#avatarButton").onclick = () => {
        panel("photoChoices");
        dialog.showModal();
    };
    find(".close-photo").onclick = () => dialog.close();
    find("#uploadChoice").onclick = () => panel("photoUpload");
    find("#viewChoice").onclick = () => panel("photoPreview");
    const input = find("#photoUpload input");
    input.onchange = () => input.setCustomValidity(input.files[0]?.size > 1048576 ? "Choose an image up to 1 MB." : "");
    for (const button of document.querySelectorAll("[data-edit]")) {
        const fields = button.form.querySelector("fieldset");
        function edit(active) {
            button.parentElement.hidden = active;
            // Hidden submit buttons can still be triggered by Enter in a text field.
            for (const action of button.parentElement.querySelectorAll("button[name=action]")) action.disabled = active;
            fields.disabled = fields.hidden = !active;
            if (active) fields.querySelector("input").focus();
            else {
                button.form.reset();
                button.focus();
            }
        }
        fields.addEventListener("keydown", event => {
            if (event.key === "Enter" && event.target.tagName === "INPUT" && !event.defaultPrevented && !event.isComposing) {
                event.preventDefault();
                button.form.requestSubmit(fields.querySelector("button:not([type=button])"));
            }
        });
        button.onclick = () => edit(true);
        fields.querySelector("[data-cancel]").onclick = () => edit(false);
    }
    const add = find("[data-add]");
    if (add) {
        const form = find("#newAddress");
        add.onclick = () => {
            form.hidden = false;
            form.elements.label.focus();
        };
        find("[data-hide]").onclick = () => {
            form.hidden = true;
            add.focus();
        };
    }
})();
