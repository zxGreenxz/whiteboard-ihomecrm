export function PendingReturnLabel({ text }: { text: string }) {
  return (
    <span className="inline-block max-w-full whitespace-normal rounded-md bg-amber-100 px-1.5 py-0.5 text-[11.5px] font-semibold leading-4 text-amber-900">
      {text}
    </span>
  );
}
