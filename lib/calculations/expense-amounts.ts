import { roundWeight } from "./pcda/rounding.ts";

type ExpenseAmounts = { quantity: number; rate: number; baseAmount: number; totalAmount: number; tax: number; freight: number; discount: number };
type Decimal = { coefficient: bigint; scale: number };
const two = BigInt(2);
const ten = BigInt(10);

function decimal(value: number): Decimal {
  const [mantissa, exponent = "0"] = String(value).split("e");
  const [whole, fraction = ""] = mantissa.split(".");
  return { coefficient: BigInt(whole + fraction), scale: fraction.length - Number(exponent) };
}

function decimalProduct(quantity: number, rate: number): Decimal {
  const left = decimal(quantity);
  const right = decimal(rate);
  return { coefficient: left.coefficient * right.coefficient, scale: left.scale + right.scale };
}

function paise({ coefficient, scale }: Decimal) {
  if (scale <= 2) return coefficient * ten ** BigInt(2 - scale);
  const divisor = ten ** BigInt(scale - 2);
  return (coefficient + divisor / two) / divisor;
}

function money(value: bigint) {
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error("Amount is too large to represent in paise");
  return Number(value) / 100;
}

export function amountFromQuantityAndRate(quantity: number, rate: number) {
  if (!Number.isFinite(quantity) || !Number.isFinite(rate) || quantity < 0 || rate < 0) {
    throw new Error("Quantity and rate must be finite and nonnegative");
  }
  return money(paise(decimalProduct(quantity, rate)));
}

export function calculateExpenseAmounts(input: ExpenseAmounts) {
  if (Object.values(input).some((value) => !Number.isFinite(value) || value < 0)) {
    throw new Error("Expense quantities, rates and charges must be finite and nonnegative");
  }
  // Existing entry forms use zero as their auto-calculate sentinel. Keep that
  // contract until those forms carry an explicit manual/derived amount basis.
  const base = paise(input.baseAmount ? decimal(input.baseAmount) : decimalProduct(input.quantity, input.rate));
  if (input.totalAmount) return { base: money(base), total: money(paise(decimal(input.totalAmount))) };

  const charges = [decimal(input.tax), decimal(input.freight)];
  const discount = decimal(input.discount);
  const scale = Math.max(2, discount.scale, ...charges.map((charge) => charge.scale));
  const atScale = (value: Decimal) => value.coefficient * ten ** BigInt(scale - value.scale);
  const total = charges.reduce((sum, charge) => sum + atScale(charge), atScale({ coefficient: base, scale: 2 })) - atScale(discount);
  if (total < BigInt(0)) throw new Error("The discount exceeds the expense and its charges");
  return { base: money(base), total: money(paise({ coefficient: total, scale })) };
}

export function complementaryBlendPercent(value:string):number|null {
  const percent=Number(value);
  return Number.isFinite(percent)?roundWeight(Math.max(0,100-percent)):null;
}
