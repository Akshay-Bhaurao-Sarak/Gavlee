for (const row of document.querySelectorAll(".attendance-sheet tbody tr")) {
    const status = row.querySelector("[name=status]");
    if (status.disabled) continue;
    function update() {
        const away = ["Leave", "Absent"].includes(status.value);
        for (const input of row.querySelectorAll("input:not([type=hidden])")) input.disabled = away;
    }
    status.addEventListener("change", update);
    update();
}
