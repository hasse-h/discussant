import { html, css, LitElement } from '../../assets/lit-core-2.7.4.min.js';
import { unifiedPageStyles } from './sharedPageStyles.js';

export class FeedbackView extends LitElement {
    static styles = [
        unifiedPageStyles,
        css`
            .about-text {
                margin: 0;
                font-size: var(--font-size-sm);
                color: var(--text-secondary);
                line-height: 1.5;
            }
        `,
    ];

    render() {
        return html`
            <div class="unified-page">
                <div class="unified-wrap">
                    <div class="page-title">Feedback</div>

                    <section class="surface">
                        <p class="about-text">
                            Send Discussant feedback to your Discussant maintainers. Bugs that also occur in the upstream project can be reported at
                            github.com/sohzm/cheating-daddy/issues.
                        </p>
                    </section>
                </div>
            </div>
        `;
    }
}

customElements.define('feedback-view', FeedbackView);
