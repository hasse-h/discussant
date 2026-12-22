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
                        <p class="about-text">Report Discussant bugs and feedback at https://github.com/hasse-h/discussant/issues.</p>
                    </section>
                </div>
            </div>
        `;
    }
}

customElements.define('feedback-view', FeedbackView);
