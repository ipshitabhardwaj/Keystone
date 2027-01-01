/**
 * The six organisations of the fictional town of Alder Vale. These are simulated rules,
 * not real law, leases or insurance terms. Each organisation's server publishes only its
 * own entry.
 */
import { CONTRACT_VERSION, type Permit, type Rule, type RuleContract } from "../../core/contract.js";
import { DIRECTORY } from "./scenario.js";

type OrgId = "health" | "landlord" | "insurer" | "market" | "council" | "commissary";

type RuleInput = [id: string, title: string, type: Rule["type"], when: string[], then: string[], extra: { hard?: boolean; unsettled?: boolean; description: string; section: string }];
type PermitInput = [id: string, title: string, effect: Permit["effect"], days: number, fee: number, prerequisites: string[], description: string];

function rule(owner: string, document: string, [id, title, type, when, then, extra]: RuleInput): Rule {
  return {
    id: `${owner}.${id}`, owner, authority: owner, title, description: extra.description, type, when, then,
    waivable: !extra.hard, certainty: extra.unsettled ? "unsettled" : "settled", status: "active",
    source: { document, section: extra.section },
  };
}

function contract(id: OrgId, document: string, facts: [string, string][], rules: RuleInput[], permits: PermitInput[]): RuleContract {
  const entry = DIRECTORY.find((d) => d.id === id) as (typeof DIRECTORY)[number];
  return {
    contract: CONTRACT_VERSION,
    organisation: { id, name: entry.name, role: entry.role },
    revision: 1,
    amendment: "",
    facts: facts.map(([fact, label]) => ({ id: `${id}.${fact}`, label })),
    rules: rules.map((r) => rule(id, document, r)),
    permits: permits.map(([permit, title, effect, days, fee, prerequisites, description]) => ({
      id: `${id}.${permit}`, authority: id, title, description, effect, days, fee, prerequisites, status: "available",
    })),
  };
}

const grant = (fact: string): Permit["effect"] => ({ kind: "grant", fact });
const waive = (ruleId: string): Permit["effect"] => ({ kind: "waive", ruleId });
const hard = true;

const ALL: Record<OrgId, RuleContract> = {
  health: contract(
    "health",
    "Home and Shared Kitchen Food Order",
    [["label_approval", "Approved food label"], ["inspection", "Passed kitchen inspection"]],
    [
      ["no-shipping", "No posting of home-kitchen food", "forbid", ["make.home_kitchen", "sell.shipping"], [], { hard, section: "§4(a)", description: "Food baked at home is sold directly to the customer. It may not be posted." }],
      ["no-retail", "No shop sales of home-kitchen food", "forbid", ["make.home_kitchen", "sell.retail_store"], [], { hard, section: "§4(b)", description: "Food baked at home may not be sold through a shop or distributor." }],
      ["certificate-home", "Home bakers need a food certificate", "require", ["make.home_kitchen"], ["has.food_certificate"], { hard, section: "§2(a)", description: "Anyone preparing food for sale at home holds a food handler certificate." }],
      ["certificate-shared", "Shared-kitchen bakers need a food certificate", "require", ["make.shared_kitchen"], ["has.food_certificate"], { hard, section: "§2(b)", description: "Anyone preparing food in a shared kitchen holds a food handler certificate." }],
      ["label-shop", "Shop goods need an approved label", "require", ["sell.retail_store"], ["health.label_approval"], { hard, section: "§7(a)", description: "Food sold through a shop carries a label the department has approved." }],
      ["label-post", "Posted goods need an approved label", "require", ["sell.shipping"], ["health.label_approval"], { hard, section: "§7(b)", description: "Food sent by post carries a label the department has approved." }],
      ["inspect-volume", "Larger home bakeries are inspected", "require", ["make.home_kitchen", "you.high_volume"], ["health.inspection"], { section: "§9", description: "A home kitchen producing more than 40 loaves a week must pass an inspection." }],
    ],
    [
      ["grant-label", "Approve a food label", grant("health.label_approval"), 10, 40, ["has.food_certificate"], "Review of the label and ingredients list."],
      ["grant-inspection", "Inspect the kitchen", grant("health.inspection"), 21, 60, ["has.food_certificate"], "A visit by an environmental health officer."],
    ],
  ),
  landlord: contract(
    "landlord",
    "Residential lease",
    [["noc", "Landlord's no-objection certificate"], ["business_use_consent", "Landlord's business-use consent"]],
    [
      ["no-pickup", "No customer pickups at the property", "forbid", ["sell.home_pickup"], [], { section: "Clause 14", description: "Customers may not collect goods from the residential property." }],
      ["noc-home", "A home bakery needs the landlord's NOC", "require", ["make.home_kitchen", "you.rents_home"], ["landlord.noc"], { hard, section: "Clause 9", description: "A tenant preparing food for sale needs a written no-objection certificate." }],
      ["business-use", "Trading from the door needs business-use consent", "require", ["sell.home_pickup", "you.rents_home"], ["landlord.business_use_consent"], { hard, section: "Clause 15", description: "A tenant receiving customers needs consent for business use." }],
      ["volume", "No commercial-scale baking in the flat", "forbid", ["make.home_kitchen", "you.rents_home", "you.high_volume"], [], { section: "Clause 16", description: "The flat's kitchen may not be used to bake more than 40 loaves a week." }],
    ],
    [
      ["issue-noc", "Issue a no-objection certificate", grant("landlord.noc"), 7, 0, [], "Birchwood states in writing that it does not object to a home kitchen at the flat."],
      ["allow-pickup", "Allow customer pickups", waive("landlord.no-pickup"), 14, 25, [], "An exception to Clause 14 for bread collection."],
      ["grant-business-use", "Consent to business use", grant("landlord.business_use_consent"), 14, 35, [], "Consent under Clause 15."],
      ["allow-volume", "Allow larger batches", waive("landlord.volume"), 30, 100, [], "An exception to Clause 16."],
    ],
  ),
  insurer: contract(
    "insurer",
    "Underwriting guide",
    [],
    [
      ["cover-needs-policy", "Home bakers need a home-kitchen policy first", "require", ["has.product_liability", "make.home_kitchen"], ["has.home_kitchen_policy"], { hard, section: "PL-2", description: "Product liability cover for a home baker is issued only on top of a home-kitchen policy." }],
      ["policy-needs-noc", "A tenant's policy needs the landlord's NOC", "require", ["has.home_kitchen_policy", "you.rents_home"], ["landlord.noc"], { hard, section: "HK-1", description: "A home-kitchen policy for a rented home needs the landlord's no-objection certificate." }],
      ["cover-shared", "Shared-kitchen cover needs membership", "require", ["has.product_liability", "make.shared_kitchen"], ["commissary.membership"], { hard, section: "PL-3", description: "Cover for shared-kitchen produce is issued to registered members of a licensed kitchen." }],
      ["home-scale", "Home policy stops at household scale", "forbid", ["has.home_kitchen_policy", "you.high_volume"], [], { hard, section: "HK-4", description: "The home-kitchen policy is not issued for more than 40 loaves a week." }],
    ],
    [],
  ),
  market: contract(
    "market",
    "Vendor handbook",
    [["stall_allocation", "Allocated market pitch"]],
    [
      ["insurance", "Vendors need product liability insurance", "require", ["sell.market_stall"], ["has.product_liability"], { section: "3.2", description: "A stall holder must have valid product liability insurance." }],
      ["pitch", "A stall needs an allocated pitch", "require", ["sell.market_stall"], ["market.stall_allocation"], { hard, section: "2.1", description: "Nobody trades without a pitch allocated by the market office." }],
      ["certificate", "Food vendors show a food certificate", "require", ["sell.market_stall"], ["has.food_certificate"], { hard, section: "3.4", description: "Food stall holders display a food handler certificate." }],
      ["named-kitchen", "Off-site producers name their kitchen", "require", ["sell.market_stall", "make.shared_kitchen"], ["commissary.membership"], { hard, section: "3.5", description: "Produce from a shared kitchen is accepted only from its registered members." }],
    ],
    [
      ["grant-pitch", "Allocate a pitch", grant("market.stall_allocation"), 14, 30, ["council.registration"], "The market allocates pitches to registered food businesses."],
      ["trial-stall", "Temporary trial stall", waive("market.insurance"), 3, 10, [], "A short trial stall without product liability insurance."],
    ],
  ),
  council: contract(
    "council",
    "Local Trading Byelaws",
    [["registration", "Registered food business"], ["trading_licence", "Trading licence"]],
    [
      ["register-pickup", "Selling from home needs registration", "require", ["sell.home_pickup"], ["council.registration"], { hard, section: "B1", description: "Anyone selling food from a residence registers a food business." }],
      ["register-shop", "Supplying a shop needs registration", "require", ["sell.retail_store"], ["council.registration"], { hard, section: "B2", description: "Anyone supplying food to a shop registers a food business." }],
      ["register-post", "Selling by post needs registration", "require", ["sell.shipping"], ["council.registration"], { hard, section: "B3", description: "Anyone posting food to customers registers a food business." }],
      ["licence-volume", "Larger producers need a trading licence", "require", ["you.high_volume"], ["council.trading_licence"], { hard, section: "B6", description: "Producing more than 40 loaves a week needs a trading licence." }],
      ["home-collection", "Home collection may breach zoning", "forbid", ["make.home_kitchen", "sell.home_pickup"], [], { unsettled: true, section: "Z-4 (under review)", description: "Whether a home bakery may receive customers in a residential zone is under review. No decision has been published." }],
    ],
    [
      ["register", "Register the food business", grant("council.registration"), 2, 20, [], "Entry on the food business register."],
      ["license", "Issue a trading licence", grant("council.trading_licence"), 30, 120, ["council.registration"], "A licence for larger producers."],
    ],
  ),
  commissary: contract(
    "commissary",
    "Membership terms",
    [["membership", "Shared-kitchen membership"], ["bulk_slot", "Bulk production slot"]],
    [
      ["members-only", "Only members may bake here", "require", ["make.shared_kitchen"], ["commissary.membership"], { hard, section: "1", description: "Use of the kitchen is limited to members." }],
      ["hygiene", "Members hold a food certificate", "require", ["commissary.membership"], ["has.food_certificate"], { hard, section: "4", description: "Every member holds a food handler certificate." }],
      ["no-doorstep", "No home collection of kitchen goods", "forbid", ["make.shared_kitchen", "sell.home_pickup"], [], { hard, section: "7", description: "Goods baked here are not handed to customers from a residence." }],
      ["bulk", "Large batches need a bulk slot", "require", ["make.shared_kitchen", "you.high_volume"], ["commissary.bulk_slot"], { section: "9", description: "Baking more than 40 loaves a week needs a reserved bulk slot." }],
    ],
    [
      ["join", "Accept you as a member", grant("commissary.membership"), 5, 150, ["has.food_certificate"], "Induction and the first month's fee."],
      ["grant-bulk", "Reserve a bulk slot", grant("commissary.bulk_slot"), 7, 90, ["commissary.membership"], "A weekly long slot."],
    ],
  ),
};

/** A change of policy each of these organisations can publish, and withdraw, from its console. */
export const AMENDMENTS: Partial<Record<string, { title: string; apply(contract: RuleContract): void }>> = {
  insurer: {
    title: "Home-kitchen policies now require a passed kitchen inspection",
    apply(c) {
      c.rules.push(rule("insurer", "Underwriting guide", ["policy-needs-inspection", "A home-kitchen policy needs an inspection", "require", ["has.home_kitchen_policy"], ["health.inspection"], { hard, section: "HK-7 (new)", description: "No home-kitchen policy is issued until the kitchen has passed a health inspection." }]));
    },
  },
  landlord: {
    title: "The no-objection certificate now costs £50 and needs a food certificate first",
    apply(c) {
      const noc = c.permits.find((p) => p.id === "landlord.issue-noc") as Permit;
      noc.fee = 50;
      noc.prerequisites = ["has.food_certificate"];
      noc.description = "Birchwood issues the certificate only to tenants who already hold a food handler certificate.";
    },
  },
};

export const CONTRACTS: Record<string, RuleContract> = ALL;
