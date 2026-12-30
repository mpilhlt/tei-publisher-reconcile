// Driver for the LOCAL reconciliation testbenches (1.0 and 0.2) — not part of the profile.
// Installed into a generated-app checkout and removed again by
// skills/teipublisher-reconciliation-testing/scripts/run-testbench-cypress.sh.
//
// The bench has no version selector and sends no reconciliation Accept, so one run validates only
// the highest version the manifest advertises — the 0.2 gate therefore needs an endpoint whose
// manifest is 0.2-shaped (`?version=0.2`). See references/testbench-automation.md.
//
// Configured through Cypress env: endpoint, bench10, bench02, domdir, label.
const ENDPOINT = Cypress.env('endpoint')
const DOM_DIR = Cypress.env('domdir') || '/tmp'
const LABEL = Cypress.env('label') || 'run'

Cypress.on('uncaught:exception', (err) => {
  // The 0.2 bench throws "Failed to construct 'URL'" while its endpoint field is still empty
  // (its utils.js does `new URL('')` on the initial render). Not our app's bug.
  if (/Failed to construct 'URL'/.test(err.message)) return false
})

const draft = (name) => {
  cy.visit(name.url)
  cy.get('#endpointField').type(ENDPOINT + name.query)
  cy.get('.form-group.has-success', { timeout: 30000 })
  cy.wait(2500)
  // A stale/incorrect manifest shows up as a warning banner naming the offending properties.
  cy.get('.alert-warning').should('not.exist')
  cy.screenshot(name.prefix + '-manifest', { capture: 'viewport' })

  cy.get(name.queryInput, { timeout: 20000 }).type('Goethe')
  cy.contains('button', 'Reconcile').click()
  cy.get('.list-group-item', { timeout: 30000 }).should('have.length.at.least', 1)
  cy.get('.alert-danger').should('not.exist')
  cy.get('body').then(($b) => cy.writeFile(`${DOM_DIR}/${name.prefix}-client-run.txt`, $b.text()))
  cy.screenshot(name.prefix + '-match', { capture: 'viewport' })
}

describe(`local testbench 1.0 (${LABEL})`, () => {
  it('manifest validates and a name query reconciles', () => {
    draft({
      url: Cypress.env('bench10'),
      query: '',
      queryInput: 'input[placeholder="Name"]',
      prefix: 'tb10',
    })
  })
})

describe(`local testbench 0.2 (${LABEL})`, () => {
  it('manifest validates and a name query reconciles', () => {
    draft({
      url: Cypress.env('bench02'),
      query: '?version=0.2',
      queryInput: 'input[placeholder="Entity to reconcile"]',
      prefix: 'tb02',
    })
  })
})
