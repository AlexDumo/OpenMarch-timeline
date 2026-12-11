import React, { lazy, Suspense } from "react";

const ErrorBoundaryFallback = lazy(() => import("./ErrorBoundaryFallback"));

export default class ErrorBoundary extends React.Component<
    { children: React.ReactNode },
    { hasError: boolean; error: Error | null }
> {
    constructor(props: { children: React.ReactNode }) {
        super(props);
        this.state = { hasError: false, error: null };
    }

    static getDerivedStateFromError(error: Error) {
        return { hasError: true, error };
    }

    componentDidCatch(error: Error, errorInfo: React.ErrorInfo) {
        // Optionally log error to an error reporting service
        console.error("Uncaught error:", error, errorInfo);
    }

    handleReload = () => {
        window.location.reload();
    };

    render() {
        if (this.state.hasError) {
            return (
                <Suspense fallback={null}>
                    <ErrorBoundaryFallback
                        error={this.state.error}
                        onReload={this.handleReload}
                    />
                </Suspense>
            );
        }
        return this.props.children;
    }
}
