import { useOutletContext, useSearchParams } from 'react-router';
import QuerySuggestions from "@/components/querySuggestions.tsx";
import { MainLayoutContext } from "@/pages/mainPage.tsx";

export default function SearchPage() {
    const [searchParams] = useSearchParams();
    const query = searchParams.get('query') || '';
    const { clearQuery, logoMap } = useOutletContext<MainLayoutContext>();

    return <QuerySuggestions query={query} clearQuery={clearQuery} logoMap={logoMap} />;
}
