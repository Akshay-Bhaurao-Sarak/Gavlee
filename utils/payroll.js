// All amounts are integer paise. Monthly deductions are entered explicitly.
function calculate(person, ledger) {
  if (ledger.paid) return ledger.slip;
  const { basis, rate, overtime } = person;
  let units = basis === "Monthly" ? 1 : 0,
    minutes = 0,
    bonus = 0,
    deductions = 0;
  for (const day of ledger.days) {
    if (!["Present", "Late", "Half-day"].includes(day.status)) continue;
    if (basis === "Daily") units += day.status === "Half-day" ? 0.5 : 1;
    if (basis === "Per delivery") units += day.deliveries || 0;
    minutes += day.extra || 0;
  }
  for (const entry of ledger.entries) {
    if (entry.kind === "Bonus") bonus += entry.amount;
    else deductions += entry.amount;
  }
  const base = Math.round(rate * units),
    extra = Math.round((minutes * overtime) / 60);
  return {
    basis,
    rate,
    units,
    base,
    extra,
    overtime,
    bonus,
    deductions,
    net: base + extra + bonus - deductions,
  };
}
module.exports = calculate;
