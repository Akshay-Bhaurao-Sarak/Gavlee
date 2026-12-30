(() => {
    const form = document.querySelector(".employee-photo");
    const input = form.elements.photo;
    const button = form.querySelector("button");
    let preview;
    input.onchange = () => {
        const file = input.files[0];
        button.hidden = true;
        if (!file) return;
        input.setCustomValidity(file.size > 1048576 ? "Choose a JPG or PNG up to 1 MB." : "");
        if (!input.reportValidity()) return;
        if (preview) URL.revokeObjectURL(preview);
        preview = URL.createObjectURL(file);
        const image = new Image();
        image.alt = "Selected profile photo";
        image.src = preview;
        form.querySelector("img, span").replaceWith(image);
        button.hidden = false;
    };
})();
