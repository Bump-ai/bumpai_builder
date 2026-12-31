const dollars = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });

export const creditValueLabel = "Credit value";
export const creditValueHelp = "USD equivalent of the credits used at this run’s platform credit rate.";

export function formatCreditValue(value: number) {
  return value > 0 && value < 0.01 ? "<$0.01" : dollars.format(value);
}
