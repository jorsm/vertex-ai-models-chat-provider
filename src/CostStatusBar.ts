import * as vscode from "vscode";
import { AuthManager } from "./auth/AuthManager";
import { ModelCatalogResolver } from "./ModelCatalogResolver";
import { UsageTrackerService } from "./UsageTrackerService";
import { Logger } from "./utils/Logger";

export class CostStatusBar implements vscode.Disposable {
    private readonly statusBarItem: vscode.StatusBarItem;
    private readonly usageTracker: UsageTrackerService;
    private readonly authManager: AuthManager;
    private readonly catalogResolver: ModelCatalogResolver;
    private readonly disposables: vscode.Disposable[] = [];
    private readonly logger = new Logger("CostStatusBar");

    constructor(usageTracker: UsageTrackerService, authManager: AuthManager, catalogResolver: ModelCatalogResolver) {
        this.usageTracker = usageTracker;
        this.authManager = authManager;
        this.catalogResolver = catalogResolver;

        // Create the status bar item aligned to the right (priority 100 to stick near the edge)
        this.statusBarItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
        this.statusBarItem.command = "vertexAiChat.showDashboard";
        this.statusBarItem.tooltip = "Click to open Usage Dashboard";

        // Listen to usage updates
        this.disposables.push(
            this.usageTracker.onUsageUpdated(() => {
                this.updateStatusBar().catch((err) => this.logger.log(`Error updating status bar on usage update: ${err}`));
            }),
        );

        // Listen to auth updates
        this.disposables.push(
            this.authManager.onAuthUpdated(() => {
                this.updateStatusBar().catch((err) => this.logger.log(`Error updating status bar on auth update: ${err}`));
            }),
        );

        // Initial update
        this.updateStatusBar().catch((err) => this.logger.log(`Error updating status bar on initialization: ${err}`));
        this.statusBarItem.show();
    }

    public async updateStatusBar(): Promise<void> {
        try {
            const todayCost = await this.usageTracker.getTodayTotalCost();
            const endpointSetting = vscode.workspace.getConfiguration("vertexAiChat").inspect<string>("proxyUrl");
            const proxy = endpointSetting?.globalValue?.trim() || endpointSetting?.defaultValue?.trim();
            const identity = proxy ? undefined : await this.authManager.getIdentity();
            const activeMethod = this.authManager.getActiveMethod();
            const config = vscode.workspace.getConfiguration("vertexAiChat");

            // Inspect to see where the project ID is coming from
            const inspection = config.inspect<string>("projectId");
            const projectId = config.get<string>("projectId") || "";

            let projectSource = "Unset";
            if (inspection?.workspaceValue) {
                projectSource = "Workspace Setting";
            } else if (inspection?.globalValue) {
                projectSource = "Global (User) Setting";
            } else if (inspection?.defaultValue) {
                projectSource = "Default";
            }

            // Determine icon based on auth type
            let icon = "$(pulse)"; // Default
            let methodDesc = "Default (ADC)";

            if (proxy) {
                icon = "$(cloud)";
                methodDesc = "Proxy: personal gcloud login";
            } else if (activeMethod) {
                if (activeMethod.type === "secret") {
                    icon = "$(key)";
                    methodDesc = `Secret: ${activeMethod.value}`;
                } else if (activeMethod.type === "file") {
                    icon = "$(file)";
                    methodDesc = "Local JSON File";
                } else if (activeMethod.type === "adc") {
                    icon = "$(cloud)";
                    methodDesc = "gcloud ADC";
                }
            }

            // Determine catalog source
            const catalogSource = await this.catalogResolver.getActiveSource();
            let catalogDesc = "Bundled Catalog";
            if (catalogSource === "workspace") {
                catalogDesc = "Workspace Override (`.vscode/models.json`)";
            } else if (catalogSource === "user") {
                catalogDesc = "User Override";
            } else if (catalogSource === "remote") {
                catalogDesc = "Remote Catalog";
            } else if (catalogSource === "proxy") {
                catalogDesc = "Server Catalog";
            }

            // Format to 2 decimal places with $
            const formattedCost = `$${todayCost.toFixed(2)}`;
            this.statusBarItem.text = `${icon} Today: ${formattedCost}`;

            const identityText = proxy ? "**Account:** Personal CLI account; verified by the proxy" : identity ? `**Account:** ${identity}` : "**Account:** Not signed in (using ADC)";

            const tooltip = new vscode.MarkdownString();
            tooltip.appendMarkdown(`### Vertex AI Usage\n\n`);
            tooltip.appendMarkdown(`**Today's Cost:** ${formattedCost}\n\n`);
            tooltip.appendMarkdown(`---\n\n`);
            tooltip.appendMarkdown(`**Project:** \`${projectId || "(Unset)"}\`\n*Source: ${projectSource}*\n\n`);
            tooltip.appendMarkdown(`**Auth Method:** ${methodDesc}\n\n`);
            tooltip.appendMarkdown(`**Model Catalog:** ${catalogDesc}\n\n`);
            tooltip.appendMarkdown(`${identityText}\n\n`);
            tooltip.appendMarkdown(`---\n\n`);
            tooltip.appendMarkdown(`*Click to open Dashboard*`);

            this.statusBarItem.tooltip = tooltip;
        } catch (error) {
            this.logger.log(`Error updating status bar: ${error}`);
            this.statusBarItem.text = `$(pulse) Today: $--.--`;
            this.statusBarItem.tooltip = "Click to open Usage Dashboard";
        }
    }

    public dispose(): void {
        this.statusBarItem.dispose();
        this.disposables.forEach((d) => d.dispose());
    }
}
