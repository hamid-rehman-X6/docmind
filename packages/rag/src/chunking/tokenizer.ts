import { Tiktoken } from 'js-tiktoken/lite';
import cl100k from 'js-tiktoken/ranks/cl100k_base';

let tokenizer: Tiktoken | undefined;

export function countTokens(text: string) {
  tokenizer ??= new Tiktoken(cl100k);
  // Strings that resemble reserved tokens are ordinary document text.
  return tokenizer.encode(text, [], []).length;
}
