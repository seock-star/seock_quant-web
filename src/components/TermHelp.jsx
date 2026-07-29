export default function TermHelp({ term, description, children }) {
  return (
    <span className="term-help">
      <span>{children || term}</span>
      <button type="button" aria-label={`${term} 설명`}>?</button>
      <span className="term-tooltip" role="tooltip">{description}</span>
    </span>
  );
}
