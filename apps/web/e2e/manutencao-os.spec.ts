import { execFileSync } from 'node:child_process';
import { randomInt } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { E2E_EMAIL, E2E_SENHA } from './usuario';

// OS com foto (08/12/2026): a evidência ia como data URL inteira no corpo, passava dos 100 KB do Express e o filtro
// global respondia 500 ("Não foi possível salvar a OS"). Agora a foto é reduzida no navegador, a API aceita até 3 MB
// e o modal só fecha depois que o servidor confirma.

const CARGA = { timeout: 30_000 };

async function entrar(page: Page) {
  await page.goto('/#/login');
  await page.getByPlaceholder('voce@empresa.com.br').fill(E2E_EMAIL);
  await page.getByPlaceholder('Sua senha').fill(E2E_SENHA);
  await page.getByRole('button', { name: 'Acessar plataforma' }).click();
  await expect(page).not.toHaveURL(/#\/login/, CARGA);
}

/** BMP 24 bits com ruído (não comprime): ~9 MB, como a foto de um celular sem tratamento. */
function fotoGrande(w = 2000, h = 1500): Buffer {
  const linha = Math.ceil((w * 3) / 4) * 4;
  const dados = linha * h;
  const b = Buffer.alloc(54 + dados);
  b.write('BM', 0);
  b.writeUInt32LE(54 + dados, 2);
  b.writeUInt32LE(54, 10);
  b.writeUInt32LE(40, 14);
  b.writeInt32LE(w, 18);
  b.writeInt32LE(h, 22);
  b.writeUInt16LE(1, 26);
  b.writeUInt16LE(24, 28);
  b.writeUInt32LE(dados, 34);
  for (let i = 54; i < b.length; i++) b[i] = (i * 2654435761) >>> 24;
  return b;
}

test.describe('manutenção — OS', () => {
  test.describe.configure({ mode: 'serial', timeout: 120_000 });
  let titulo: string;

  test.beforeEach(async ({ page }) => {
    titulo = `E2E OS ${randomInt(100_000, 999_999_999)}`;
    await entrar(page);
  });

  test.afterEach(() => {
    execFileSync(process.execPath, ['scripts/e2e-manutencao.mjs', 'limpar', titulo], { cwd: '../api' });
  });

  test('nova OS com foto grande salva, fecha o modal e aparece na lista', async ({ page }) => {
    await page.goto('/#/manutencao?aba=os');
    await page.getByRole('button', { name: 'Nova OS' }).first().click();
    const modal = page.getByRole('dialog');
    await modal.getByLabel('Título').fill(titulo);
    await modal.getByRole('region', { name: 'Evidências' }).locator('input[type=file]').setInputFiles({ name: 'foto.bmp', mimeType: 'image/bmp', buffer: fotoGrande() });
    await expect(modal.getByText('foto.bmp')).toBeVisible(CARGA);

    await modal.getByRole('button', { name: 'Salvar OS' }).click();
    await expect(page.getByRole('dialog')).toBeHidden(CARGA);
    await expect(page.getByText(/Não foi possível salvar a OS/)).toHaveCount(0);

    // navegador limpo: a OS (com a foto) vem só da API
    await page.evaluate(() => localStorage.clear());
    await entrar(page);
    await page.goto('/#/manutencao?aba=os');
    await expect(page.getByText(titulo).locator('visible=true').first()).toBeVisible(CARGA);
  });
});

// Plano por modelo com marcos (08/12/2026): item no catálogo → plano ligado ao modelo com o item no marco → o ativo do
// modelo aparece nas Preventivas pelo odômetro (base de 9.600 km lançada numa OS) e a preventiva nasce sozinha.
test.describe('manutenção — plano por marcos', () => {
  test.describe.configure({ mode: 'serial', timeout: 180_000 });
  let n: string;
  let placa: string;

  test.beforeEach(async ({ page }) => {
    n = String(randomInt(100_000, 999_999_999));
    placa = JSON.parse(execFileSync(process.execPath, ['scripts/e2e-manutencao.mjs', 'preparar', n], { cwd: '../api' }).toString()).placa;
    await entrar(page);
  });

  test.afterEach(() => {
    execFileSync(process.execPath, ['scripts/e2e-manutencao.mjs', 'desfazer', n], { cwd: '../api' });
  });

  test('marca cadastrada na aba Marcas de Ativos', async ({ page }) => {
    await page.goto('/#/ativos?aba=marcas');
    await page.getByLabel('Nome da nova marca').fill(`E2E Marca ${n}`);
    await page.getByRole('button', { name: 'Adicionar marca' }).click();
    await page.getByLabel('Buscar marca').fill(`E2E Marca ${n}`);
    await expect(page.getByLabel(`Nome da marca E2E Marca ${n}`)).toBeVisible(CARGA);
  });

  test('modelo cadastrado com o veículo, item, plano do modelo e preventiva pelo odômetro; odômetro na lista de ativos', async ({ page, isMobile }) => {
    // o modelo é cadastrado em Ativos › Modelos, com marca nova, e o veículo é ligado a ele ali
    await page.goto('/#/ativos?aba=modelos');
    await page.getByRole('button', { name: 'Novo modelo' }).click();
    let modal = page.getByRole('dialog');
    await modal.getByRole('combobox', { name: 'Marca' }).fill(`E2E Marca ${n}`); // digita a marca que não existe: "Cadastrar nova marca" tem de continuar na lista
    await page.getByRole('option', { name: 'Cadastrar nova marca' }).click();
    await modal.getByLabel('Nome da nova marca').fill(`E2E Marca ${n}`);
    await modal.getByLabel('Modelo', { exact: true }).fill(`Modelo ${n}`);
    await modal.getByLabel('Buscar veículo').fill(placa);
    await modal.getByRole('checkbox', { name: new RegExp(`Ligar ${placa}`) }).locator('xpath=ancestor::label').click(); // input sr-only dentro do label
    await modal.getByRole('button', { name: 'Salvar modelo' }).click();
    await expect(page.getByRole('dialog')).toBeHidden(CARGA);
    await page.getByLabel('Buscar modelo').fill(`Modelo ${n}`);
    await expect(page.locator(isMobile ? 'div' : 'tr').filter({ hasText: `Modelo ${n}` }).last()).toContainText('1', CARGA);

    await page.goto('/#/manutencao?aba=itens');
    await page.getByRole('button', { name: 'Novo item' }).click();
    modal = page.getByRole('dialog');
    await modal.getByLabel('Nome').fill(`E2E Item ${n}`);
    await modal.getByLabel('Custo de referência (R$)').fill('30');
    await modal.getByRole('button', { name: 'Salvar item' }).click();
    await expect(page.getByRole('dialog')).toBeHidden(CARGA);
    await expect(page.getByText(`E2E Item ${n}`).locator('visible=true').first()).toBeVisible(CARGA);

    await page.goto('/#/manutencao?aba=planos');
    await page.getByRole('button', { name: 'Novo plano' }).click();
    modal = page.getByRole('dialog');
    await modal.getByLabel('Nome', { exact: true }).fill(`E2E Plano ${n}`);
    await modal.getByLabel('Buscar modelo').fill(`Modelo ${n}`);
    await modal.getByText(`E2E Marca ${n} Modelo ${n}`).click();
    await expect(modal.getByRole('list', { name: 'Modelos escolhidos' })).toContainText(`Modelo ${n}`);
    const busca = modal.getByRole('combobox', { name: 'Adicionar item ao marco de 10.000 km' });
    await busca.scrollIntoViewIfNeeded(); // no mobile o campo fica abaixo do rodapé fixo do modal
    await busca.fill(`E2E Item ${n}`);
    await page.getByRole('option', { name: `E2E Item ${n}` }).click();
    await expect(modal.getByLabel(`Quantidade de E2E Item ${n}`)).toBeVisible();
    await modal.getByRole('button', { name: 'Salvar plano' }).click();
    await expect(page.getByRole('dialog')).toBeHidden(CARGA);
    await expect(page.getByText(`E2E Plano ${n}`).locator('visible=true').first()).toBeVisible(CARGA);

    // 9.600 km com marco de 10.000 e antecedência de 1.000: "próxima" → ao abrir a Manutenção a OS do marco nasce sozinha
    await page.goto('/#/manutencao?aba=preventivas');
    await page.reload();
    const linha = page.locator(isMobile ? 'div' : 'tr').filter({ hasText: placa }).filter({ hasText: `E2E Plano ${n}` }).last();
    await expect(linha).toContainText('10.000 km', CARGA);
    await expect(linha).toContainText(/OS aberta|Abrir OS/, CARGA);

    await page.goto('/#/ativos');
    if (!isMobile) {
      await expect(page.getByRole('columnheader', { name: 'Odômetro' })).toBeVisible(CARGA);
      await page.getByLabel('Buscar ativo').fill(placa);
      await expect(page.locator('tr').filter({ hasText: placa }).first()).toContainText('9.600', CARGA);
    }
  });
});
