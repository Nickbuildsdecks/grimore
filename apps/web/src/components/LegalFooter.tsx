/**
 * The notices every page carries: Wizards of the Coast's Fan Content Policy disclaimer, the credit
 * for card data and images, and the affiliate disclosure for the buy links.
 *
 * The Fan Content wording is the policy's own required text; keep it word for word. The affiliate
 * line is the visible disclosure the buy buttons rely on, so it sits on every page rather than in
 * a tooltip.
 */
export function LegalFooter() {
  return (
    <footer
      data-testid="legal-footer"
      className="mx-auto max-w-5xl space-y-1.5 px-4 pb-6 pt-10 text-center text-[0.72rem] leading-relaxed text-muted-foreground"
    >
      <p>
        Grimore is unofficial Fan Content permitted under the Fan Content Policy. Not approved/endorsed by
        Wizards. Portions of the materials used are property of Wizards of the Coast. ©Wizards of the Coast LLC.
      </p>
      <p>
        Card data and images are provided by{" "}
        <a href="https://scryfall.com" target="_blank" rel="noreferrer" className="underline underline-offset-2">
          Scryfall
        </a>
        . Grimore is not produced by or endorsed by Scryfall.
      </p>
      <p>
        Buy links to TCGplayer are affiliate links: Grimore may earn a commission on purchases made through them,
        at no extra cost to you.
      </p>
    </footer>
  )
}
