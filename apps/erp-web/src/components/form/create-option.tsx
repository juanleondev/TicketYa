/** In the list of a search that found nothing: registers what is missing. */
export const CreateOption = ({ onCreate }: { onCreate: () => void }) => (
  <button
    type="button"
    tabIndex={-1}
    // Keeps the focus in the field, whose blur would close the list before the click.
    onPointerDown={(event) => event.preventDefault()}
    onClick={onCreate}
    className="flex min-h-11 w-full items-center rounded-md bg-secondary px-2 py-1 text-left text-secondary-foreground lg:min-h-9"
  >
    Registrarlo ahora (Enter)
  </button>
);
